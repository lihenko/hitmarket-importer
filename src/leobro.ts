import { readFile } from "node:fs/promises";

import { parseLeobroFeed } from "./feeds/leobro-parser";

import { importProduct } from "./importer/import-product";

import { db } from "./database/connection";

import {
  startImportRun,
  finishImportRun,
} from "./database/import-runs";


/**
 * ============================================================
 * LEOBRO IMPORT
 * ============================================================
 *
 * Запуск:
 *
 * npx tsx src/leobro.ts
 * npx tsx src/leobro.ts --category=303
 * npx tsx src/leobro.ts --id=141222
 * npx tsx src/leobro.ts --limit=1
 *
 * Мінімальний залишок для "в наявності":
 * LEOBRO_MIN_STOCK=3 npx tsx src/leobro.ts
 */

function getArg(name: string): string | null {

  const arg =
    process.argv.find(
      (a) =>
        a.startsWith(`--${name}=`)
    );

  return arg
    ? (arg.split("=")[1] ?? null)
    : null;

}


async function main() {

  let runId: number | null = null;

  try {

    console.log("=================================");
    console.log("🚀 HITMARKET LEOBRO IMPORT");
    console.log("=================================");
    console.log();


    /**
     * --------------------------------------------------------
     * ФІЛЬТРИ
     * --------------------------------------------------------
     */

    const targetCategoryId =
      getArg("category");

    const targetProductId =
      getArg("id");

    const limitValue =
      getArg("limit") !== null
        ? Number(getArg("limit"))
        : null;

    const limit =
      limitValue !== null &&
      Number.isFinite(limitValue) &&
      limitValue > 0
        ? Math.floor(limitValue)
        : null;


    console.log(
      `🎯 Category filter: ${targetCategoryId ?? "ALL"}`
    );

    if (targetProductId) {
      console.log(
        `🎯 Product ID filter: ${targetProductId}`
      );
    }

    if (limit !== null) {
      console.log(
        `🔢 Limit: ${limit}`
      );
    }

    console.log();


    /**
     * --------------------------------------------------------
     * ШЛЯХ ДО ФІДА
     * --------------------------------------------------------
     */

    const feedPath =
      "src/feeds/leobro_feed.xml";

    await readFile(
      feedPath,
      "utf8"
    );

    console.log(
      `📦 Reading feed: ${feedPath}`
    );


    /**
     * --------------------------------------------------------
     * ПОЧАТОК IMPORT RUN
     * --------------------------------------------------------
     */

    runId =
      await startImportRun(
        "leobro_feed.xml"
      );

    console.log(
      `🆔 Import run ID: ${runId}`
    );

    console.log();


    /**
     * --------------------------------------------------------
     * ПАРСИМО ФІД
     * --------------------------------------------------------
     */

    const products =
      await parseLeobroFeed(
        feedPath
      );

    console.log(
      `📦 Products in feed: ${products.length}`
    );

    console.log();


    /**
     * --------------------------------------------------------
     * ФІЛЬТРУЄМО ТОВАРИ
     * --------------------------------------------------------
     */

    let productsToImport =
      products;

    if (targetProductId) {

      productsToImport =
        productsToImport.filter(
          (product) =>
            product.sourceOfferId ===
            targetProductId
        );

    }

    if (targetCategoryId) {

      productsToImport =
        productsToImport.filter(
          (product) =>
            product.category?.id ===
            targetCategoryId
        );

    }

    if (limit !== null) {

      productsToImport =
        productsToImport.slice(
          0,
          limit
        );

    }


    console.log(
      `🎯 Products selected for import: ${productsToImport.length}`
    );

    if (targetCategoryId) {

      const categoryNames =
        new Set(
          productsToImport
            .map(
              product =>
                product.category?.name
            )
            .filter(Boolean)
        );

      for (
        const categoryName
        of categoryNames
      ) {

        console.log(
          `📂 Category: ${categoryName}`
        );

      }

    }


    /**
     * --------------------------------------------------------
     * ЯКЩО НІЧОГО НЕ ВІДІБРАНО
     * --------------------------------------------------------
     */

    if (
      productsToImport.length === 0
    ) {

      if (targetProductId) {

        console.log(
          `⚠️ No product found with ID ${targetProductId}`
        );

      } else if (targetCategoryId) {

        console.log(
          `⚠️ No products found for category ${targetCategoryId}`
        );

      } else {

        console.log(
          "⚠️ No products selected for import"
        );

      }

      console.log();

      if (runId !== null) {

        await finishImportRun(
          runId,
          {
            totalOffers: 0,
            status: "completed",
          }
        );

      }

      return;

    }

    console.log();


    /**
     * --------------------------------------------------------
     * ЛІЧИЛЬНИКИ
     * --------------------------------------------------------
     */

    let created = 0;

    let updated = 0;

    let unchanged = 0;

    let skipped = 0;

    let failed = 0;


    /**
     * --------------------------------------------------------
     * ІМПОРТ ТОВАРІВ
     * --------------------------------------------------------
     */

    for (
      const [
        index,
        product,
      ]
      of productsToImport.entries()
    ) {

      console.log(
        "================================="
      );

      console.log(
        `📦 Product ${index + 1}/${productsToImport.length}`
      );

      console.log(
        `ID: ${product.sourceOfferId}`
      );

      console.log(
        `SKU: ${product.sku}`
      );

      console.log(
        `Name: ${product.name}`
      );

      console.log(
        `Price: ${product.price}`
      );

      console.log(
        `Available: ${product.available} (stock: ${product.stock})`
      );

      console.log(
        `Needs translation: ${product.needsTranslation}`
      );

      console.log(
        `Category ID: ${product.category?.id ?? "none"}`
      );

      console.log(
        `Category: ${product.category?.name ?? "none"}`
      );

      console.log(
        `Images: ${product.images.length}`
      );

      console.log(
        `Params: ${product.params.length}`
      );

      console.log(
        "================================="
      );


      try {

        const result =
          await importProduct(
            product
          );

        console.log(
          `✅ Result: ${result.status}`
        );

        switch (
          result.status
        ) {

          case "created":

            created++;

            break;


          case "updated":

            updated++;

            break;


          case "unchanged":

            unchanged++;

            break;


          case "skipped":

            skipped++;

            break;

        }

      } catch (error) {

        failed++;

        console.error(
          "❌ Product import failed:"
        );

        console.error(
          error
        );

      }

      console.log();

    }


    /**
     * --------------------------------------------------------
     * ПІДСУМОК
     * --------------------------------------------------------
     */

    console.log();
    console.log("=================================");
    console.log("📊 LEOBRO IMPORT SUMMARY");
    console.log("=================================");

    console.log(
      `Total offers in feed: ${products.length}`
    );

    console.log(
      `Selected for import: ${productsToImport.length}`
    );

    if (targetProductId) {
      console.log(
        `Product ID: ${targetProductId}`
      );
    }

    if (targetCategoryId) {
      console.log(
        `Category ID: ${targetCategoryId}`
      );
    }

    if (limit !== null) {
      console.log(
        `Limit: ${limit}`
      );
    }

    console.log(
      `Created: ${created}`
    );

    console.log(
      `Updated: ${updated}`
    );

    console.log(
      `Unchanged: ${unchanged}`
    );

    console.log(
      `Skipped: ${skipped}`
    );

    console.log(
      `Failed: ${failed}`
    );

    console.log(
      "================================="
    );


    /**
     * --------------------------------------------------------
     * ЗАВЕРШУЄМО IMPORT RUN
     * --------------------------------------------------------
     */

    if (runId !== null) {

      await finishImportRun(
        runId,
        {
          totalOffers:
            productsToImport.length,

          status:
            "completed",
        }
      );

    }

    console.log();
    console.log(
      "✅ LeoBro import finished"
    );


  } catch (error) {

    console.error();
    console.error(
      "❌ LEOBRO IMPORT FAILED"
    );

    console.error(
      error
    );

    if (runId !== null) {

      try {

        await finishImportRun(
          runId,
          {
            totalOffers: 0,
            status: "completed",
          }
        );

      } catch (finishError) {

        console.error(
          "❌ Failed to finish import run:"
        );

        console.error(
          finishError
        );

      }

    }

    process.exitCode = 1;


  } finally {

    await db.end();

  }

}


main();