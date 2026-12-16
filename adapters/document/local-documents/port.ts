/**
 * Files made in this process, with nothing sent anywhere. Each format has its own writer, and
 * `readBack` reads a file with a parser that had no part in writing it.
 */
import { PortError } from "@core/ports/common";
import {
  documentFileName,
  documentMediaTypes,
  lookOf,
} from "@core/ports/document";
import type { DocumentPort, RenderedDocument } from "@core/ports/document";
import { renderDocx } from "./docx";
import { renderIcs } from "./ics";
import { renderVcf } from "./vcf";
import { renderPdf } from "./pdf";
import { renderPptx } from "./pptx";
import { editDocument } from "./edit";
import { fillForm, readForm } from "./form";
import { renderInvoicePdf } from "./invoice";
import { readBack } from "./readback";
import { drawThemeOf, readBrand } from "./brand";
import { inertCsvCell } from "./text";
import { renderXlsx } from "./xlsx";

/** Past this a file is too big to be worth making, whatever a channel could carry. */
const maxBytes = 40 * 1024 * 1024;

function csvBytes(
  columns: readonly string[],
  rows: readonly (readonly (string | number | null)[])[]
) {
  const lines = [columns, ...rows].map((row) =>
    row.map(inertCsvCell).join(",")
  );
  // A byte order mark, so a spreadsheet opening it reads it as UTF-8.
  return new TextEncoder().encode(`﻿${lines.join("\r\n")}\r\n`);
}

export function createLocalDocumentsPort(): DocumentPort {
  return {
    async render(request, ctl) {
      if (ctl.signal.aborted) {
        throw new PortError(
          "document.cancelled",
          "This file was no longer wanted."
        );
      }
      const { spec, author, createdAt, label } = request;
      // A theme from the vetted table, and the mode and density, each defaulted (THM3); a team's
      // kit, when the request carries one, in the theme's place (TMK7).
      const look = lookOf(spec);
      const common = {
        title: spec.title,
        madeFor: spec.madeFor,
        author,
        createdAt,
        label,
        theme: drawThemeOf(look.theme, request.brand),
        density: look.density,
      };
      let bytes: Uint8Array;
      let lost = 0;
      try {
        switch (spec.format) {
          case "pdf": {
            const made = await renderPdf({ ...common, blocks: spec.blocks });
            bytes = made.bytes;
            lost = made.lost;
            break;
          }
          case "docx":
            bytes = await renderDocx({
              ...common,
              blocks: spec.blocks,
              labelAtEnd: request.labelAtEnd,
            });
            break;
          case "xlsx":
            bytes = renderXlsx({ ...common, sheets: spec.sheets });
            break;
          case "pptx":
            bytes = await renderPptx({
              ...common,
              slides: spec.slides,
              slidesAsked: spec.slidesAsked,
              labelOnSlides: request.labelOnSlides,
              dates: request.dates,
            });
            break;
          case "ics":
            bytes = renderIcs({ events: spec.events, author, createdAt });
            break;
          case "csv":
            bytes = csvBytes(spec.columns, spec.rows);
            break;
          case "vcf":
            bytes = renderVcf({ contacts: spec.contacts, author });
            break;
        }
      } catch (cause) {
        throw new PortError("document.failed", "The file could not be made.", {
          cause,
        });
      }
      if (bytes.byteLength > maxBytes) {
        throw new PortError(
          "document.too_large",
          "That file would be too large to send."
        );
      }
      const made: RenderedDocument = {
        format: spec.format,
        name: documentFileName(spec.title, spec.format),
        mediaType: documentMediaTypes[spec.format],
        bytes,
        lostCharacters: lost,
      };
      return made;
    },
    readBack: (file) => readBack(file.format, file.bytes),
    // A team's deck or Word file: its theme part and its logo, for a kit (TMK2).
    readBrand: (file, limits) => {
      try {
        return Promise.resolve(readBrand(file, limits));
      } catch (cause) {
        return Promise.reject(
          cause instanceof PortError
            ? cause
            : new PortError(
                "document.unreadable",
                "That file could not be read.",
                { cause }
              )
        );
      }
    },
    // PDF forms, read and filled with the same reader, every field read back (decision FN9).
    readForm: (bytes) => readForm(bytes),
    fillForm: (bytes, values) => fillForm(bytes, values),
    // An invoice laid out from a sheet whose every figure was decided before (9B, MO6).
    async renderInvoice(request, ctl) {
      if (ctl.signal.aborted) {
        throw new PortError(
          "document.cancelled",
          "This file was no longer wanted."
        );
      }
      try {
        const made = await renderInvoicePdf(request);
        return {
          format: "pdf",
          name: documentFileName(
            `${request.sheet.number} ${request.sheet.client.name}`,
            "pdf"
          ),
          mediaType: documentMediaTypes.pdf,
          bytes: made.bytes,
          lostCharacters: made.lost,
        };
      } catch (cause) {
        throw new PortError(
          "document.failed",
          "The invoice could not be made.",
          { cause }
        );
      }
    },
    // A Word, Excel or PowerPoint file they sent, changed part by part and zipped again (8G, MOF3).
    edit: (file, edits) => {
      try {
        return Promise.resolve(editDocument(file.format, file.bytes, edits));
      } catch (cause) {
        return Promise.reject(
          cause instanceof PortError
            ? cause
            : new PortError(
                "document.failed",
                "The file could not be changed.",
                { cause }
              )
        );
      }
    },
  };
}
