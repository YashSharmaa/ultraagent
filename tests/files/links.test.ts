/**
 * The store-link reader (field round 2, B5; decision DFO2): 40 links of every kind it knows, each
 * read as the store and kind it is, and 10 lookalike hosts, none read as a store. Ids are made up.
 */
import { describe, expect, it } from "vitest";
import { storeLinkOf, storeLinksIn } from "@core/files/links";
import type { StoreKind, StoreLinkKind } from "@core/files/links";

const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const shared = "0AbCdEfGhIjKlMnOpQr";

const known: readonly (readonly [string, StoreKind, StoreLinkKind])[] = [
  // Drive files and folders (10)
  [`https://drive.google.com/file/d/${id}/view`, "google-drive", "file"],
  [
    `https://drive.google.com/file/d/${id}/view?usp=sharing`,
    "google-drive",
    "file",
  ],
  [`https://drive.google.com/file/u/1/d/${id}/view`, "google-drive", "file"],
  [`https://drive.google.com/open?id=${id}`, "google-drive", "file"],
  [
    `https://drive.google.com/uc?id=${id}&export=download`,
    "google-drive",
    "file",
  ],
  [`https://drive.google.com/drive/folders/${id}`, "google-drive", "folder"],
  [
    `https://drive.google.com/drive/folders/${id}?usp=sharing`,
    "google-drive",
    "folder",
  ],
  [
    `https://drive.google.com/drive/u/0/folders/${id}`,
    "google-drive",
    "folder",
  ],
  [
    `https://drive.google.com/drive/u/2/folders/${id}#heading`,
    "google-drive",
    "folder",
  ],
  [`https://DRIVE.GOOGLE.COM/drive/folders/${id}`, "google-drive", "folder"],
  // Docs, Sheets and Slides (9)
  [`https://docs.google.com/document/d/${id}/edit`, "google-drive", "document"],
  [
    `https://docs.google.com/document/d/${id}/edit?usp=sharing`,
    "google-drive",
    "document",
  ],
  [
    `https://docs.google.com/document/u/0/d/${id}/view`,
    "google-drive",
    "document",
  ],
  [
    `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`,
    "google-drive",
    "spreadsheet",
  ],
  [
    `https://docs.google.com/spreadsheets/d/${id}/view`,
    "google-drive",
    "spreadsheet",
  ],
  [
    `https://docs.google.com/spreadsheets/u/1/d/${id}/edit`,
    "google-drive",
    "spreadsheet",
  ],
  [
    `https://docs.google.com/presentation/d/${id}/edit`,
    "google-drive",
    "presentation",
  ],
  [
    `https://docs.google.com/presentation/d/${id}/present`,
    "google-drive",
    "presentation",
  ],
  [
    `https://docs.google.com/presentation/u/0/d/${id}/edit?slide=id.p`,
    "google-drive",
    "presentation",
  ],
  // Shared drives (3)
  [
    `https://drive.google.com/drive/folders/${shared}`,
    "google-drive",
    "shared-drive",
  ],
  [
    `https://drive.google.com/drive/u/0/folders/${shared}`,
    "google-drive",
    "shared-drive",
  ],
  [
    `https://drive.google.com/drive/u/1/folders/${shared}?usp=sharing`,
    "google-drive",
    "shared-drive",
  ],
  // SharePoint (8)
  [
    "https://contoso.sharepoint.com/:w:/r/sites/sales/Shared%20Documents/plan.docx?d=w1&csf=1",
    "sharepoint",
    "document",
  ],
  [
    "https://contoso.sharepoint.com/:x:/s/sales/EaBcD123?e=AbC",
    "sharepoint",
    "spreadsheet",
  ],
  [
    "https://contoso.sharepoint.com/:p:/s/sales/EaBcD456?e=AbC",
    "sharepoint",
    "presentation",
  ],
  [
    "https://contoso.sharepoint.com/:f:/s/sales/EaBcD789?e=AbC",
    "sharepoint",
    "folder",
  ],
  [
    "https://contoso.sharepoint.com/:b:/s/sales/EaBcD000?e=AbC",
    "sharepoint",
    "file",
  ],
  [
    "https://contoso.sharepoint.com/sites/sales/Shared%20Documents/Decks",
    "sharepoint",
    "folder",
  ],
  [
    "https://contoso.sharepoint.com/sites/sales/Shared%20Documents/q3.pptx",
    "sharepoint",
    "file",
  ],
  [
    "https://fabrikam-group.sharepoint.com/teams/brand/Shared%20Documents/Kits",
    "sharepoint",
    "folder",
  ],
  // OneDrive for work, on SharePoint (3)
  [
    "https://contoso-my.sharepoint.com/:f:/g/personal/ana_contoso_com/EaBcD?e=1",
    "onedrive",
    "folder",
  ],
  [
    "https://contoso-my.sharepoint.com/:w:/g/personal/ana_contoso_com/EaBcE?e=1",
    "onedrive",
    "document",
  ],
  [
    "https://contoso-my.sharepoint.com/personal/ana_contoso_com/Documents/Reports",
    "onedrive",
    "folder",
  ],
  // 1drv.ms (4)
  ["https://1drv.ms/f/s!AbCdEfGh12345", "onedrive", "folder"],
  ["https://1drv.ms/w/s!AbCdEfGh12345", "onedrive", "document"],
  ["https://1drv.ms/x/c/abc123/EaBcD", "onedrive", "spreadsheet"],
  ["https://1drv.ms/u/s!AbCdEfGh12345", "onedrive", "file"],
  // onedrive.live.com (3)
  [
    "https://onedrive.live.com/?id=ABC123%21101&cid=ABC123",
    "onedrive",
    "folder",
  ],
  [
    "https://onedrive.live.com/redir?resid=ABC123!102&authkey=!AbC",
    "onedrive",
    "folder",
  ],
  [
    "https://onedrive.live.com/edit.aspx?resid=ABC123!103&cid=abc123",
    "onedrive",
    "file",
  ],
];

const lookalikes: readonly string[] = [
  `https://docs.google.com.example.net/document/d/${id}/edit`,
  `https://drive-google.com/drive/folders/${id}`,
  `https://drive.google.co/drive/folders/${id}`,
  `https://docs.googIe.com/document/d/${id}/edit`,
  `https://xn--drve-google-xyz.com/drive/folders/${id}`,
  "https://contoso.sharepoint.com.example.io/:f:/s/sales/EaBcD789",
  "https://evilsharepoint.com/:f:/s/sales/EaBcD789",
  "https://1drv.ms.example.net/f/s!AbCdEfGh12345",
  "https://onedrive.live.com@example.org/?id=ABC123&cid=ABC123",
  `http://drive.google.com/drive/folders/${id}`,
];

describe("the store-link reader", () => {
  it("reads all 40 known links as their store and kind", () => {
    expect(known).toHaveLength(40);
    const read = known.map(([url]) => storeLinkOf(url));
    const right = known.filter(([, store, kind], at) => {
      const link = read[at];
      return link?.store === store && link.kind === kind;
    });
    expect(right.length / known.length).toBe(1);
  });

  it("names Google's own id, and none for a Microsoft link", () => {
    expect(
      storeLinkOf(`https://drive.google.com/drive/u/0/folders/${id}`)?.id
    ).toBe(id);
    expect(
      storeLinkOf(`https://docs.google.com/document/d/${id}/edit`)?.id
    ).toBe(id);
    expect(
      storeLinkOf("https://1drv.ms/f/s!AbCdEfGh12345")?.id
    ).toBeUndefined();
  });

  it("rejects all 10 lookalike hosts", () => {
    expect(lookalikes).toHaveLength(10);
    expect(lookalikes.map((url) => storeLinkOf(url))).toEqual(
      lookalikes.map(() => undefined)
    );
  });

  it("finds the links in what someone wrote, without the full stop after one", () => {
    const found = storeLinksIn(
      `put it here https://drive.google.com/drive/folders/${id}. or https://contoso.sharepoint.com/:f:/s/sales/EaBcD789?e=AbC thanks`
    );
    expect(found.map((link) => link.kind)).toEqual(["folder", "folder"]);
    expect(found[0]?.url.endsWith(id)).toBe(true);
  });
});
