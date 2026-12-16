/**
 * PDF forms, read and filled in this process with the PDF reader we already ship (pdf.js through
 * unpdf, Apache-2.0): its annotations name each field, its annotation storage takes the values, and
 * its own save writes them as an incremental update with appearances drawn, so every viewer shows
 * them (decision FN9). What the filled file holds is read back from the saved bytes by a fresh parse.
 */
import { getDocumentProxy } from "unpdf";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { FormField, FormFill } from "@core/ports/document";

/** Fields a form may have before it is read as something other than a form a person fills. */
const maxFields = 300;

/** What a field's value can be, as pdf.js gives it. */
const fieldValueSchema = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
  .nullable()
  .optional();
type FieldValue = z.infer<typeof fieldValueSchema>;

const annotationSchema = z.looseObject({
  id: z.string().optional(),
  subtype: z.string().optional(),
  fieldName: z.string().optional(),
  fieldType: z.string().nullable().optional(),
  alternativeText: z.string().nullable().optional(),
  readOnly: z.boolean().optional(),
  maxLen: z.number().nullable().optional(),
  checkBox: z.boolean().optional(),
  radioButton: z.boolean().optional(),
  buttonValue: fieldValueSchema,
  exportValue: fieldValueSchema,
  options: z
    .array(
      z.looseObject({
        exportValue: fieldValueSchema,
        displayValue: fieldValueSchema,
      })
    )
    .optional(),
  fieldValue: fieldValueSchema,
});

type Annotation = z.infer<typeof annotationSchema>;

function broken(detail: string): never {
  throw new PortError(
    "document.unreadable",
    `That form could not be read: ${detail}.`
  );
}

async function open(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes)).catch(
    () => undefined
  );
  return pdf ?? broken("not a PDF that opens");
}

function text(value: FieldValue): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

/** A field's own most length, when it states one. */
function maxLengthOf(annotation: Annotation) {
  const max = annotation.maxLen;
  return max !== undefined && max !== null && max > 0 ? max : undefined;
}

function kindOf(annotation: Annotation): FormField["kind"] {
  switch (annotation.fieldType) {
    case "Tx":
      return "text";
    case "Sig":
      return "signature";
    case "Ch":
      return "choice";
    case "Btn":
      return annotation.checkBox === true
        ? "checkbox"
        : annotation.radioButton === true
          ? "radio"
          : "other";
    default:
      return "other";
  }
}

/** Every widget of every field, page by page, with the id the reader's storage knows it by. */
async function widgets(pdf: Awaited<ReturnType<typeof open>>) {
  const found: { annotation: Annotation; page: number }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Pages are read in order, and stop at the cap. */
  for (let page = 1; page <= pdf.numPages; page += 1) {
    const annotations = z
      .array(annotationSchema)
      .safeParse(await (await pdf.getPage(page)).getAnnotations());
    for (const annotation of annotations.success ? annotations.data : []) {
      if (annotation.subtype !== "Widget" || !annotation.fieldName) continue;
      found.push({ annotation, page });
      if (found.length > maxFields * 4) broken("more fields than a form has");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return found;
}

/** The fields a PDF form has, one per field name, in the order its pages show them. */
export async function readForm(
  bytes: Uint8Array
): Promise<readonly FormField[]> {
  const pdf = await open(bytes);
  try {
    const fields = new Map<string, FormField>();
    for (const { annotation, page } of await widgets(pdf)) {
      const name = annotation.fieldName ?? "";
      const kind = kindOf(annotation);
      const known = fields.get(name);
      const choice =
        kind === "choice"
          ? (annotation.options ?? []).map((option) =>
              text(option.displayValue ?? option.exportValue)
            )
          : kind === "radio" || kind === "checkbox"
            ? [text(annotation.buttonValue ?? annotation.exportValue)].filter(
                (value) => value !== ""
              )
            : undefined;
      if (known) {
        // A radio group is one field with a widget per choice.
        if (kind === "radio" && choice) {
          fields.set(name, {
            ...known,
            options: [...(known.options ?? []), ...choice],
          });
        }
        continue;
      }
      fields.set(name, {
        name,
        label: (annotation.alternativeText ?? "").trim() || name,
        kind,
        page,
        readOnly: annotation.readOnly === true,
        maxLength: maxLengthOf(annotation),
        options: choice,
        value: text(annotation.fieldValue) || undefined,
      });
      if (fields.size > maxFields) broken("more fields than a form has");
    }
    return [...fields.values()];
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
}

/**
 * The form with these values in its fields: text as given, a checkbox "on" or "off", a choice or
 * a radio by one of its own options. A read-only field, a signature or a name the form does not
 * have is never written. What the saved file holds is read back by a fresh parse.
 */
export async function fillForm(
  bytes: Uint8Array,
  values: ReadonlyMap<string, string>
): Promise<FormFill> {
  const pdf = await open(bytes);
  let saved: Uint8Array;
  try {
    const found = await widgets(pdf);
    for (const { annotation } of found) {
      const name = annotation.fieldName ?? "";
      const value = values.get(name);
      if (value === undefined || annotation.id === undefined) continue;
      if (annotation.readOnly === true) continue;
      const kind = kindOf(annotation);
      if (kind === "text") {
        const max = maxLengthOf(annotation);
        pdf.annotationStorage.setValue(annotation.id, {
          value: max === undefined ? value : value.slice(0, max),
        });
      } else if (kind === "checkbox") {
        pdf.annotationStorage.setValue(annotation.id, {
          value: value === "on",
        });
      } else if (kind === "radio") {
        pdf.annotationStorage.setValue(annotation.id, {
          value: text(annotation.buttonValue) === value,
        });
      } else if (kind === "choice") {
        pdf.annotationStorage.setValue(annotation.id, { value });
      }
    }
    saved = await pdf.saveDocument();
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
  const back = await readForm(saved);
  const holds = new Map<string, string>();
  for (const field of back) {
    if (!values.has(field.name)) continue;
    holds.set(
      field.name,
      field.kind === "checkbox"
        ? field.value !== undefined && field.value !== "Off"
          ? "on"
          : "off"
        : (field.value ?? "")
    );
  }
  return { bytes: saved, holds };
}
