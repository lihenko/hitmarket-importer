import { readFile } from "node:fs/promises";
import { XMLParser } from "fast-xml-parser";

/**
 * ============================================================
 * LEOBRO FEED PARSER  (b2b.leobro.ua, YML)
 * ============================================================
 *
 * Файл:  src/feeds/leobro-parser.ts
 * Фід:   src/feeds/leobro_feed.xml
 *
 * npm i fast-xml-parser   (якщо ще немає)
 *
 * ENV (необов'язково):
 *   LEOBRO_MIN_STOCK=3            мінімальний залишок для "в наявності"
 *   LEOBRO_OLD_PRICE_FACTOR=1.2   old_price = price * factor
 */


/* ============================================================ */
/* SETTINGS                                                     */
/* ============================================================ */

/** Мінімальний залишок, нижче якого товар вважаємо недоступним. */
const MIN_STOCK = Number(process.env.LEOBRO_MIN_STOCK ?? 3);

/**
 * Націнка за діапазонами оптової ціни: [оптова ціна менша за, множник].
 * Підкрути під свою маржу.
 */
const MARKUP_TIERS: Array<[number, number]> = [
  [1500, 1.5],
  [3000, 1.4],
  [7000, 1.3],
  [Infinity, 1.22],
];

/** Стара ціна = роздрібна × цей коефіцієнт */
const OLD_PRICE_FACTOR = Number(
  process.env.LEOBRO_OLD_PRICE_FACTOR ?? 1.2
);

/** Українські назви категорій (у фіді тільки російські). */
const CATEGORY_UA: Record<string, string> = {
  "307": "Двір і сад",
  "283": "Батути",
  "288": "Басейни",
  "289": "Теплиці",
  "303": "Шезлонги та розкладні ліжка",
  "291": "Садові меблі",
  "333": "Садові гойдалки",
  "334": "Садові парасолі",
};


/* ============================================================ */
/* TYPES                                                        */
/* ============================================================ */

export interface LeobroCategory {
  id: string;
  name: string;
  path: string[];
}

export interface LeobroProduct {
  supplier: "leobro";
  source: "leobro";
  sourceOfferId: string;
  sku: string;
  name: string;
  description: string;
  /** true, якщо назва/опис лишились російськими (немає UA-версії) */
  needsTranslation: boolean;
  /** Роздрібна ціна, UAH */
  price: number;
  /** Стара (закреслена) ціна, UAH */
  oldPrice?: number;
  /** Оптова (b2b) ціна з фіда, UAH */
  supplierPrice: number;
  available: boolean;
  stock: number;
  vendor?: string;
  country?: string;
  barcode?: string;
  url: string;
  images: string[];
  params: { name: string; value: string }[];
  packaging: {
    weightKg?: number;
    widthCm?: number;
    depthCm?: number;
    heightCm?: number;
  };
  category?: LeobroCategory;
}


/* ============================================================ */
/* HELPERS                                                      */
/* ============================================================ */

function textOf(node: unknown): string {

  if (node == null) {
    return "";
  }

  if (typeof node === "object") {

    const t =
      (node as Record<string, unknown>)["#text"];

    return t == null
      ? ""
      : String(t).trim();

  }

  return String(node).trim();

}


function toNumber(
  value?: string | null
): number | undefined {

  if (!value) {
    return undefined;
  }

  const n =
    parseFloat(
      value
        .replace(",", ".")
        .replace(/[^\d.]/g, "")
    );

  return Number.isFinite(n)
    ? n
    : undefined;

}


function plain(html: string): string {

  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

}


function detectLang(
  text: string
): "uk" | "ru" {

  if (/[їєґ]/i.test(text)) {
    return "uk";
  }

  if (/[ыэъё]/i.test(text)) {
    return "ru";
  }

  return "uk";

}


/** Округлення вгору до ціни, що закінчується на 9: 2098.5 -> 2099 */
function endWith9(n: number): number {

  return Math.ceil(n / 10) * 10 - 1;

}


/** Оптова ціна -> роздрібна + стара */
function calcRetail(wholesale: number): {
  price: number;
  oldPrice: number;
} {

  const factor =
    MARKUP_TIERS.find(
      ([max]) => wholesale < max
    )?.[1] ?? 1.3;

  const price =
    endWith9(
      wholesale * factor
    );

  const oldPrice =
    endWith9(
      price * OLD_PRICE_FACTOR
    );

  return {
    price,
    oldPrice,
  };

}


/**
 * Чистимо HTML-опис:
 * повні <html>-документи, h1, inline-стилі, артефакти генерації.
 */
function cleanHtml(raw: string): string {

  let html = raw.trim();

  const body =
    html.match(
      /<body[^>]*>([\s\S]*?)<\/body>/i
    );

  if (body?.[1]) {
    html = body[1];
  }

  return html
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<\/?(html|body)[^>]*>/gi, "")
    .replace(/<h1[\s\S]*?<\/h1>/gi, "") // заголовок і так є на сторінці
    .replace(/\s(style|class|dir|lang|id)="[^"]*"/gi, "")
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    // артефакт генерації: "Як чітко видно на файлі image_xxx.png, ..."
    .replace(
      /Як чітко видно на файлі\s+\S+\.(?:png|jpe?g),?\s*([а-яіїєґ])/i,
      (_m, c: string) => c.toUpperCase()
    )
    .replace(/<p>\s*<\/p>/gi, "")
    .trim();

}


function pickDescription(
  ua: string,
  ru: string
): {
  html: string;
  lang: "uk" | "ru";
} {

  const uaClean = cleanHtml(ua);

  if (plain(uaClean).length >= 40) {

    return {
      html: uaClean,
      lang: detectLang(plain(uaClean)),
    };

  }

  const ruClean = cleanHtml(ru);

  if (plain(ruClean).length >= 40) {

    return {
      html: ruClean,
      lang: detectLang(plain(ruClean)),
    };

  }

  return {
    html: "",
    lang: "uk",
  };

}


/* ============================================================ */
/* MAIN PARSER                                                  */
/* ============================================================ */

export async function parseLeobroFeed(
  feedPath: string
): Promise<LeobroProduct[]> {

  const xml =
    await readFile(
      feedPath,
      "utf8"
    );

  const parser =
    new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      parseTagValue: false, // vendorCode "682" має лишитись рядком
      parseAttributeValue: false,
      trimValues: true,
      isArray: (name) =>
        [
          "category",
          "offer",
          "picture",
          "param",
        ].includes(name),
    });

  const parsed =
    parser.parse(xml);

  const shop =
    parsed?.yml_catalog?.shop;

  if (!shop) {
    throw new Error(
      "LeoBro feed: <shop> not found"
    );
  }


  /* ---------------- categories ---------------- */

  interface CatNode {
    name: string;
    parentId: string | null;
  }

  const catMap =
    new Map<string, CatNode>();

  for (
    const c
    of shop.categories?.category ?? []
  ) {

    const id =
      String(c["@_id"]);

    catMap.set(
      id,
      {
        name:
          CATEGORY_UA[id] ??
          textOf(c),

        parentId:
          c["@_parentId"]
            ? String(c["@_parentId"])
            : null,
      }
    );

  }

  const buildCategory = (
    id: string | null
  ): LeobroCategory | undefined => {

    if (!id) {
      return undefined;
    }

    const self =
      catMap.get(id);

    if (!self) {
      return undefined;
    }

    const path: string[] = [];

    let cursor: string | null = id;

    while (cursor !== null) {

      const node: CatNode | undefined =
        catMap.get(cursor);

      if (!node) {
        break;
      }

      path.unshift(node.name);

      cursor = node.parentId;

    }

    return {
      id,
      name: self.name,
      path,
    };

  };


  /* ---------------- offers ---------------- */

  const products: LeobroProduct[] = [];

  let skipped = 0;

  for (
    const offer
    of shop.offers?.offer ?? []
  ) {

    const id =
      String(offer["@_id"]);

    /* ціна */
    const wholesale =
      toNumber(
        textOf(offer.price)
      );

    /* картинки */
    const images: string[] =
      (offer.picture ?? [])
        .map(textOf)
        .filter(Boolean);

    if (
      !wholesale ||
      images.length === 0
    ) {

      skipped++;

      continue;

    }

    const {
      price,
      oldPrice,
    } = calcRetail(wholesale);

    /* params */
    const params: {
      name: string;
      value: string;
    }[] =
      (offer.param ?? [])
        .map((p: any) => ({
          name: String(
            p["@_name"] ?? ""
          ).trim(),

          value: textOf(p),
        }))
        .filter(
          (p: {
            name: string;
            value: string;
          }) =>
            p.name &&
            p.value
        );

    const param = (
      name: string
    ): string | undefined =>
      params.find(
        (p) => p.name === name
      )?.value;

    /* name: UA -> fallback RU */
    const nameUa =
      textOf(offer.name_ua);

    const nameRu =
      textOf(offer.name);

    const name =
      nameUa || nameRu;

    /* description */
    const desc =
      pickDescription(
        textOf(offer.description_ua),
        textOf(offer.description)
      );

    /* availability */
    const stock =
      parseInt(
        textOf(
          offer.quantity_in_stock
        ) || "0",
        10
      ) || 0;

    const available =
      offer["@_available"] === "true" &&
      stock >= MIN_STOCK;

    products.push({

      supplier: "leobro",

      source: "leobro",

      sourceOfferId: id,

      sku:
        textOf(offer.vendorCode),

      name,

      description:
        desc.html,

      needsTranslation:
        detectLang(name) === "ru" ||
        (
          desc.html !== "" &&
          desc.lang === "ru"
        ),

      price,

      oldPrice,

      supplierPrice:
        wholesale,

      available,

      stock,

      vendor:
        textOf(offer.vendor) || undefined,

      country:
        textOf(
          offer.country_of_origin
        ) || undefined,

      barcode:
        param("Штрих-код"),

      url:
        textOf(offer.url),

      images,

      params,

      packaging: {
        weightKg:
          toNumber(
            param("Вес в упаковке, кг")
          ),

        widthCm:
          toNumber(
            param("Ширина в упаковке (см)")
          ),

        depthCm:
          toNumber(
            param("Глубина в упаковке (см)")
          ),

        heightCm:
          toNumber(
            param("Высота в упаковке (см)")
          ),
      },

      category:
        buildCategory(
          offer.categoryId
            ? textOf(offer.categoryId)
            : null
        ),

    });

  }

  console.log(
    `🧩 LeoBro: parsed ${products.length}, skipped ${skipped} (no price/images)`
  );

  return products;

}