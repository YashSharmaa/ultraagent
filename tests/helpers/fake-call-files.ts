/**
 * A store's files as call filing uses them (field round 2, B10), in memory: files in folders by
 * their parents, a Doc's words, a Sheet's first tab read back as CSV the way the files port reads
 * it, rows appended as typed values, a file moved to the bin, and a range of rows cleared. It
 * stands in for the Drive calls requested of B5 (`parents`, `trashed`, `values:clear`) until they
 * land in the google-drive adapter and its fake. Nothing here reaches a store.
 */
import { PortError } from "@core/ports/common";
import type { WorkFileCell, WorkFileKind } from "@core/ports/files";
import type { CallFiles } from "@core/teams/calls";

interface StoredFile {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkFileKind | "folder";
  readonly parents: string[];
  text: string;
  rows: string[][];
  trashed: boolean;
}

function csvCell(cell: string) {
  return /[",\n\r]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

export class FakeCallFiles {
  readonly files = new Map<string, StoredFile>();
  readonly calls: string[] = [];
  #next = 1;

  folder(id: string, name: string) {
    this.files.set(id, {
      id,
      name,
      kind: "folder",
      parents: [],
      text: "",
      rows: [],
      trashed: false,
    });
  }

  sheet(id: string, name: string, header: readonly string[]) {
    this.files.set(id, {
      id,
      name,
      kind: "spreadsheet",
      parents: [],
      text: "",
      rows: [[...header]],
      trashed: false,
    });
  }

  /** The live files in one folder. */
  inFolder(folderId: string) {
    return [...this.files.values()].filter(
      (file) => !file.trashed && file.parents.includes(folderId)
    );
  }

  #get(fileId: string) {
    const file = this.files.get(fileId);
    if (file === undefined)
      throw new PortError("connector.not_found", "No such file.");
    return file;
  }

  readonly port: CallFiles = {
    create: (request) => {
      this.calls.push("create");
      const id = `doc${String(this.#next++).padStart(6, "0")}`;
      const parent =
        request.folder.kind === "folder" ? request.folder.id : "app-folder";
      this.files.set(id, {
        id,
        name: request.name,
        kind: request.kind,
        parents: [parent],
        text: new TextDecoder().decode(request.source.bytes),
        rows: [],
        trashed: false,
      });
      return Promise.resolve({
        id,
        kind: request.kind,
        name: request.name,
        url: `https://docs.google.com/document/d/${id}/edit`,
        modifiedAt: undefined,
      });
    },
    read: (request) => {
      this.calls.push("read");
      const file = this.#get(request.fileId);
      const text =
        file.kind === "spreadsheet"
          ? file.rows.map((row) => row.map(csvCell).join(",")).join("\n")
          : file.text;
      return Promise.resolve({
        file: {
          id: file.id,
          kind: file.kind === "folder" ? "other" : file.kind,
          name: file.name,
          url: `https://docs.google.com/document/d/${file.id}/edit`,
          modifiedAt: undefined,
        },
        text: text.slice(0, request.maxChars),
        truncated: text.length > request.maxChars,
      });
    },
    appendRows: (request) => {
      this.calls.push("appendRows");
      const file = this.#get(request.fileId);
      const first = file.rows.length + 1;
      for (const row of request.rows) {
        file.rows.push(
          row.map((cell: WorkFileCell) => (cell === null ? "" : String(cell)))
        );
      }
      return Promise.resolve({
        range: `Sheet1!A${String(first)}:F${String(first + request.rows.length - 1)}`,
        rows: request.rows.length,
      });
    },
    parentsOf: (request) => {
      this.calls.push("parentsOf");
      return Promise.resolve([...this.#get(request.fileId).parents]);
    },
    trash: (request) => {
      this.calls.push("trash");
      const file = this.#get(request.fileId);
      file.trashed = true;
      return Promise.resolve({ trashed: true });
    },
    clearRange: (request) => {
      this.calls.push("clearRange");
      const file = this.#get(request.fileId);
      const match = /^(?:.+!)?A(\d+):F(\d+)$/u.exec(request.range);
      if (!match) throw new PortError("connector.status", "Bad range.");
      for (let row = Number(match[1]); row <= Number(match[2]); row += 1) {
        const at = file.rows[row - 1];
        if (at) file.rows[row - 1] = at.map(() => "");
      }
      return Promise.resolve();
    },
  };
}
