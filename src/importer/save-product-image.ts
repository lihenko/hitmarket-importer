import sharp from "sharp";

import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";


/**
 * ============================================================
 * SAVE PRODUCT IMAGE → CLOUDFLARE R2
 * ============================================================
 *
 * Зображення більше НЕ зберігаються в powerbank-landing/public.
 * Тепер вони:
 *
 *   1. завантажуються від постачальника
 *   2. перевіряються на мінімальний розмір
 *   3. зменшуються до MAX_IMAGE_WIDTH і конвертуються у WebP
 *   4. вантажаться в R2 bucket
 *
 * Функція повертає повний публічний URL:
 *
 *   https://img.hitmarket.in.ua/products/example.webp
 *
 * Потрібні змінні середовища (.env):
 *
 *   R2_ACCOUNT_ID
 *   R2_ACCESS_KEY_ID
 *   R2_SECRET_ACCESS_KEY
 *   R2_BUCKET
 *   R2_PUBLIC_URL
 */


/**
 * Мінімальний розмір зображення.
 */
const MIN_IMAGE_WIDTH = 400;
const MIN_IMAGE_HEIGHT = 400;


/**
 * Максимальна ширина збереженого зображення.
 * Більші зменшуються, менші не збільшуються.
 */
const MAX_IMAGE_WIDTH = 1200;


/**
 * Якість WebP.
 */
const WEBP_QUALITY = 80;


/**
 * Папка (префікс) усередині bucket.
 */
const R2_PREFIX = "products";


/**
 * ============================================================
 * ENV
 * ============================================================
 *
 * Читаємо змінні в момент першого виклику, а не при імпорті,
 * щоб .env встиг завантажитись.
 */

function requireEnv(name: string): string {

  const value = process.env[name];

  if (!value) {

    throw new Error(
      `Missing environment variable: ${name}`
    );

  }

  return value;
}


let s3Client: S3Client | null = null;


function getS3Client(): S3Client {

  if (!s3Client) {

    const accountId =
      requireEnv("R2_ACCOUNT_ID");

    s3Client =
      new S3Client({
        region: "auto",
        endpoint:
          `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId:
            requireEnv("R2_ACCESS_KEY_ID"),
          secretAccessKey:
            requireEnv("R2_SECRET_ACCESS_KEY"),
        },
      });

  }

  return s3Client;
}


/**
 * ============================================================
 * HELPERS
 * ============================================================
 */

/**
 * Безпечне ім'я файлу.
 */
function toSafeFileName(
  fileName: string
): string {

  return fileName
    .trim()
    .toLowerCase()
    .replace(
      /[^a-z0-9_-]+/g,
      "-"
    )
    .replace(
      /-+/g,
      "-"
    )
    .replace(
      /^-|-$/g,
      ""
    );
}


/**
 * Чи існує файл у bucket.
 */
async function existsInR2(
  bucket: string,
  key: string
): Promise<boolean> {

  try {

    await getS3Client().send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );

    return true;

  } catch (error: any) {

    const status =
      error?.$metadata?.httpStatusCode;

    if (
      status === 404 ||
      error?.name === "NotFound" ||
      error?.name === "NoSuchKey"
    ) {
      return false;
    }

    /**
     * Будь-яка інша помилка (доступ, мережа) —
     * не ховаємо, бо інакше будемо думати,
     * що файлу немає.
     */
    throw error;
  }
}


/**
 * ============================================================
 * SAVE PRODUCT IMAGE
 * ============================================================
 *
 * Якщо файл уже є в R2 — повторно не завантажуємо.
 *
 * Якщо зображення менше 400×400 — НЕ зберігається.
 *
 * @returns
 *
 * https://img.hitmarket.in.ua/products/example.webp
 *
 * або
 *
 * null
 *
 * якщо зображення занадто маленьке.
 */
export async function saveProductImage(
  imageUrl: string,
  fileName: string
): Promise<string | null> {

  const bucket =
    requireEnv("R2_BUCKET");

  const publicBaseUrl =
    requireEnv("R2_PUBLIC_URL")
      .replace(/\/+$/, "");


  /**
   * ----------------------------------------------------------
   * KEY / PUBLIC URL
   * ----------------------------------------------------------
   */

  const safeFileName =
    toSafeFileName(fileName);

  if (!safeFileName) {

    throw new Error(
      `Invalid image file name: "${fileName}"`
    );

  }

  const key =
    `${R2_PREFIX}/${safeFileName}.webp`;

  const publicUrl =
    `${publicBaseUrl}/${key}`;


  /**
   * ----------------------------------------------------------
   * ALREADY UPLOADED?
   * ----------------------------------------------------------
   */

  if (
    await existsInR2(
      bucket,
      key
    )
  ) {

    console.log(
      `⏭️ Already in R2: ${key}`
    );

    return publicUrl;
  }


  /**
   * ----------------------------------------------------------
   * DOWNLOAD
   * ----------------------------------------------------------
   */

  console.log(
    `🖼️ Downloading image: ${imageUrl}`
  );


  const response =
    await fetch(imageUrl);


  if (!response.ok) {

    throw new Error(
      `Failed to download image: ${imageUrl} ` +
      `(${response.status} ${response.statusText})`
    );

  }


  const inputBuffer =
    Buffer.from(
      await response.arrayBuffer()
    );


  /**
   * ----------------------------------------------------------
   * IMAGE METADATA
   * ----------------------------------------------------------
   */

  const metadata =
    await sharp(inputBuffer)
      .metadata();


  const width =
    metadata.width ?? 0;

  const height =
    metadata.height ?? 0;


  console.log(
    `📐 Image size: ${width}×${height}`
  );


  /**
   * ----------------------------------------------------------
   * MINIMUM SIZE CHECK
   * ----------------------------------------------------------
   *
   * 399×500  → skip
   * 500×399  → skip
   * 400×400  → OK
   * 1200×630 → OK
   */

  if (
    width < MIN_IMAGE_WIDTH ||
    height < MIN_IMAGE_HEIGHT
  ) {

    console.log(
      `⏭️ Skipping small image: ` +
      `${width}×${height} ` +
      `(minimum ${MIN_IMAGE_WIDTH}×${MIN_IMAGE_HEIGHT})`
    );

    return null;
  }


  /**
   * ----------------------------------------------------------
   * RESIZE + WEBP
   * ----------------------------------------------------------
   *
   * Усі зображення (навіть якщо вже WebP) зменшуються
   * до MAX_IMAGE_WIDTH і перекодовуються — інакше великі
   * оригінали постачальника знову роздують сховище.
   *
   * rotate() враховує EXIF-орієнтацію.
   */

  const outputBuffer =
    await sharp(inputBuffer)
      .rotate()
      .resize({
        width: MAX_IMAGE_WIDTH,
        withoutEnlargement: true,
      })
      .webp({
        quality: WEBP_QUALITY,
      })
      .toBuffer();


  /**
   * ----------------------------------------------------------
   * UPLOAD TO R2
   * ----------------------------------------------------------
   */

  await getS3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: outputBuffer,
      ContentType: "image/webp",
      CacheControl:
        "public, max-age=31536000, immutable",
    })
  );


  console.log(
    `✅ Uploaded to R2: ${key} ` +
    `(${Math.round(outputBuffer.length / 1024)} KB)`
  );


  return publicUrl;
}