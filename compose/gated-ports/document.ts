import type { DocumentPort } from "@core/ports/document";
import { PortError } from "@core/ports/common";
import { bytesBucket } from "@core/telemetry/sanitize";
import type { PortGate } from "../gate";

/** An adapter on the chain that reads or fills no forms, which a form is never sent to. */
function noForms(): never {
  throw new PortError(
    "document.unsupported",
    "This document adapter reads no forms."
  );
}

/**
 * Making a file and reading it back, through the market's chain, and a PDF form's fields read and
 * filled (FN9). A span says what kind and how big. The form calls were missing here, so a PDF form
 * sent in the chat was always "Forms cannot be read here." on the real stack, however the adapter
 * read it in-process (XB13).
 */
export function gatedDocumentPort(gate: PortGate): DocumentPort {
  return {
    render: (request, ctl) =>
      gate.call("document", {}, ctl, async (port, _adapter, watched, note) => {
        const made = await port.render(request, watched);
        note({ bytes_bucket: bytesBucket(made.bytes.byteLength) });
        return made;
      }),
    readBack: (file, ctl) =>
      gate.call("document", {}, ctl, (port, _adapter, watched) =>
        port.readBack(file, watched)
      ),
    readForm: (bytes, ctl) =>
      gate.call("document", {}, ctl, (port, _adapter, watched) =>
        port.readForm ? port.readForm(bytes, watched) : noForms()
      ),
    fillForm: (bytes, values, ctl) =>
      gate.call("document", {}, ctl, async (port, _adapter, watched, note) => {
        if (!port.fillForm) noForms();
        const filled = await port.fillForm(bytes, values, watched);
        note({ bytes_bucket: bytesBucket(filled.bytes.byteLength) });
        return filled;
      }),
    // A Word or Excel file they sent, with their edits made (8G), through the same chain.
    edit: (file, edits, ctl) =>
      gate.call("document", {}, ctl, async (port, _adapter, watched, note) => {
        if (!port.edit) {
          throw new PortError(
            "document.unsupported",
            "This document adapter changes no files."
          );
        }
        const edited = await port.edit(file, edits, watched);
        note({ bytes_bucket: bytesBucket(edited.bytes.byteLength) });
        return edited;
      }),
    // An invoice laid out from a sheet whose every figure is decided already (9B, MO6).
    renderInvoice: (request, ctl) =>
      gate.call("document", {}, ctl, async (port, _adapter, watched, note) => {
        if (!port.renderInvoice) {
          throw new PortError(
            "document.unsupported",
            "This document adapter makes no invoices."
          );
        }
        const made = await port.renderInvoice(request, watched);
        note({ bytes_bucket: bytesBucket(made.bytes.byteLength) });
        return made;
      }),
  };
}
