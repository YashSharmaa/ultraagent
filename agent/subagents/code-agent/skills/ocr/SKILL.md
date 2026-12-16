---
description: "Use to read text from photos or scans: receipts, bills, IDs, handwritten-looking forms, scanned PDFs; English and the Indian scripts; make a scan searchable."
---

# Reading text from pictures and scans

```bash
sandbox-ocr receipt.jpg --lang eng                        # text, per page
sandbox-ocr statement.pdf --lang eng+hin --pdf searchable.pdf --pages 1-10
sandbox-ocr --list-langs                                  # eng, hin, mar, ben, tam, tel, kan, guj, mal, pan, ori, osd
```

Tesseract 5, fast models. Choose the languages the page is written in (`+` joins them); Devanagari covers Hindi and Marathi.

## Getting numbers right

- OCR is a reading, not a fact. Look at the picture with `read_file` as well, and read the figures that matter with your own eyes too.
- Check in code: line items add up to the subtotal, tax to the total, dates parse, amounts have two decimals. Anything that does not add up is listed for the person, never fixed silently.
- For tables, `pytesseract.image_to_data(image, output_type=pytesseract.Output.DATAFRAME)` gives each word with its box, so columns can be rebuilt from positions.
- A blurred or skewed photo reads better after `ImageOps.exif_transpose`, a crop to the paper, `ImageOps.grayscale` and, for faint print, `ImageOps.autocontrast`.
- Many receipts: one row per receipt in a sheet, with the file name, the date, the merchant, the total and a column saying which values were read by OCR and not checked against the picture.
