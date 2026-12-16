/**
 * The census of what the browser worker's tools hand the worker (decision BW43): every key of an
 * object a tool's `execute` returns, every value it passes on whole, and every `${...}` in its
 * words (`worker-result-fields.ts` reads them off the source), each with what it carries. A text
 * the screen has not passed never reaches a model: a page's words go only through the screened view
 * (`screened`), and everything else is our fixed words, a code, a ref, a number, our own ids, the
 * person's own words, or internal to the call (an argument of a call, the run's own state, the
 * job's evidence, which the judge reads as untrusted). What is left raw is named here as open, so a
 * new raw path cannot land unseen: a field, a value or a word a tool adds that this table does not
 * name fails, and so does one it names that is gone.
 */
import { describe, expect, it } from "vitest";
import { workerToolCensus } from "./worker-result-fields";

/** What one field, value or word of a tool's carries. */
type Carries =
  | "fixed"
  | "code"
  | "ref"
  | "number"
  | "screened"
  | "ours"
  | "theirs"
  | "internal"
  | "open: commit binding"
  | "open: page address"
  | "open: markup facts"
  | "open: recipe labels"
  | "open: page picture";

interface ToolTable {
  readonly keys: Readonly<Record<string, Carries>>;
  readonly passed: Readonly<Record<string, Carries>>;
  readonly slots: Readonly<Record<string, Carries>>;
}

/**
 * Open, each a known issue: `commit binding`, the commit fields and the pressed button's label, page
 * words read by code for the commit gate's binding (G14, SCV-PV17), which this round may not touch;
 * `page address`, the page's own address, bounded by where the browser may stand (BW40); `markup
 * facts`, a product page's markup facts beside its card (SCV-PV17, its step 5); `recipe labels`, a
 * saved recipe's labels and slot names, kept from a run's pages under REC1's rules; `page picture`,
 * `computer_action`'s picture of the page, which the text screen does not read (allowed only once
 * the page is drawn or two steps did nothing, SE2).
 */
const table = {
  "bash.ts": { keys: {}, passed: {}, slots: {} },
  "browser_act.ts": {
    keys: {
      actedHost: "internal",
      action: "code",
      after: "internal",
      afterText: "internal",
      alerted: "internal",
      before: "internal",
      beforeText: "internal",
      blocked: "internal",
      budget: "code",
      cause: "code",
      chose: "ref",
      commit: "open: commit binding",
      commits: "internal",
      confirmSkipped: "internal",
      confirms: "internal",
      covered: "code",
      done: "code",
      error: "fixed",
      evidence_id: "ours",
      expect: "internal",
      field: "code",
      found: "ref",
      found_count: "number",
      found_lines: "screened",
      heard: "internal",
      holds_length: "number",
      landed: "internal",
      last: "internal",
      lastStepAt: "internal",
      loop: "internal",
      memory: "theirs",
      moved: "code",
      navigated: "internal",
      next: "fixed",
      note: "screened",
      nudge: "fixed",
      page: "screened",
      pressed: "internal",
      // Where a press their yes bound was stopped going, and why it is asked again (BW54), kept on
      // the run, never said.
      pressWent: "internal",
      rebound: "internal",
      receipt_id: "ours",
      ref: "ref",
      refuted: "internal",
      results: "code",
      rungs: "internal",
      site: "internal",
      stage: "screened",
      state: "internal",
      steps: "internal",
      stillLoading: "internal",
      stop: "fixed",
      stopped: "internal",
      suggestions: "ref",
      targetStillThere: "internal",
      took: "code",
      // The run's transit, kept on the run (BW51), never said.
      transit: "internal",
      url: "open: page address",
      verification: "code",
      why: "fixed",
      words: "internal",
    },
    passed: {
      "browserWork()": "internal",
      current: "internal",
      'dialog.type === "confirm" && dialog.outcome === "dismissed" && dialog.ref === ref':
        "internal",
      "element.ref === ref && element.disabled !== true": "internal",
      facts: "internal",
      false: "fixed",
      // Why a step may not leave, a code (BW51).
      '"left_site"': "code",
      "judge()": "internal",
      judgedNow: "internal",
      "key !== ref": "internal",
      "lookOnly ??= lookOnlyJob(context)": "internal",
      "port.capture()": "internal",
      "port.observe()": "internal",
      "pressPageOf()": "internal",
      "reading.elements.some()": "internal",
      "setTimeout()": "internal",
      state: "internal",
      "step.commit !== undefined": "internal",
      "theirSites ??= sitesOfTheirAsk(context)": "internal",
      undefined: "fixed",
      "unprovenPress()": "code",
    },
    slots: {
      "before.text": "internal",
      "bindingHash(bindingNow(target, underPass)).slice(0, 24)": "ours",
      "browser.id": "ours",
      button: "open: commit binding",
      'confirmed ? "" : " Nothing on it confirms it went through yet."':
        "fixed",
      'evidenceOf(afterRead, "press")': "screened",
      'evidenceOf(afterRead, "press", 600)': "screened",
      fingerprint: "ours",
      handedTo: "code",
      host: "code",
      keysTaken: "fixed",
      kind: "code",
      notScreenedNote: "fixed",
      other: "code",
      'page.elements.map(({ ref }) => ref).join(",")': "ref",
      "page.url": "open: page address",
      "parsed.pathname": "internal",
      "parsed.search": "internal",
      'pressing.confirm ?? ""': "internal",
      "pressing.hash.slice(0, 32)": "ours",
      "pressing.shown.button": "open: commit binding",
      "pressing.shown.site": "code",
      quoted: "screened",
      "raised.message": "screened",
      ref: "ref",
      seller: "code",
      "shown ?? heldBackNotice": "screened",
      "shown.button": "open: commit binding",
      "shown.site": "code",
      "siteShown(target)": "code",
      "stage.page_says": "screened",
      'stage.screen === "unscreened" ? ` ${notScreenedNote}` : ""': "fixed",
      "step.action": "code",
      underPass: "open: commit binding",
      // The site a bound press was stopped going to, kept on the job in our words (BW54, BW56).
      went: "code",
      what: "fixed",
    },
  },
  "browser_snapshot.ts": {
    keys: {
      loop: "internal",
      // The followed note (BW51) before the reading's own, as browser_act's note is.
      note: "screened",
    },
    passed: {
      "browserWork()": "internal",
      "port.capture()": "internal",
      reading: "screened",
      run: "internal",
    },
    slots: {
      // The registry's followed note, its site cut short (BW51, BW49).
      followed: "fixed",
      "reading.note": "screened",
    },
  },
  "capture_browser_image.ts": {
    keys: {
      caption: "fixed",
      evidence_id: "ours",
      sent: "fixed",
    },
    passed: {
      "browserWork()": "internal",
    },
    slots: {
      caption: "fixed",
      'evidenceOf(shown, "picture")': "screened",
      "input.milestone": "code",
      "input.session_id": "ours",
      "view.fingerprint": "ours",
    },
  },
  "computer_action.ts": {
    keys: {
      loop: "internal",
      steps: "internal",
    },
    passed: {
      "browserWork()": "internal",
      current: "internal",
      "outputSchema.parse()": "open: page picture",
      "pictureKey()": "internal",
      "pressesFocused()": "internal",
    },
    slots: {
      "String(done)": "number",
      'done === 1 ? "" : "s"': "fixed",
      'hostOfAddress(focused.origin) ?? "this site"': "code",
      keysTaken: "fixed",
      kind: "code",
      // "That field takes" or "That is": our words, by whether the field named the kind (BW55).
      said: "fixed",
    },
  },
  "download_file.ts": {
    keys: {
      downloaded: "code",
      evidence_id: "ours",
      message: "fixed",
      note: "fixed",
      pages: "number",
      reads_untrusted: "screened",
      screen: "fixed",
      size_kb: "number",
    },
    passed: {
      "browserWork()": "internal",
      undefined: "fixed",
    },
    slots: {
      "String(pages)": "number",
      "cause.message": "fixed",
      "file.name": "internal",
      'pages === undefined ? "" : `, ${String(pages)} pages`': "fixed",
      reading: "screened",
      // The screen's own note on words it could not read, or that no screen read (SBD4).
      "screened.note": "fixed",
      'screened.status !== "injected" && screened.note !== undefined ? `${screened.note}\\n` : ""':
        "fixed",
      'site || "the site"': "code",
      "sniffed.format": "code",
    },
  },
  "edit_file.ts": { keys: {}, passed: {}, slots: {} },
  "fill_code_from_vault.ts": {
    keys: {
      filledFields: "number",
      origin: "code",
      success: "code",
    },
    passed: {
      "browserWork()": "internal",
      made: "internal",
    },
    slots: {
      "input.site": "code",
      "made.site": "code",
      site: "code",
    },
  },
  "fill_from_link.ts": {
    keys: {
      amount: "internal",
      currency: "internal",
      filledClaims: "number",
      frameUrl: "internal",
      id: "internal",
      origin: "code",
      selector: "internal",
      spendRequestId: "internal",
      success: "code",
      token: "internal",
      value: "internal",
    },
    passed: {
      "browserWork()": "internal",
      "fetch()": "internal",
      'field === "postal_code"': "internal",
      "value || undefined": "internal",
    },
    slots: {
      'String(card.exp_month).padStart(2, "0")': "internal",
      "String(input.amount)": "number",
      'binding.format === "MM/YY" ? String(card.exp_year).slice(-2) : String(card.exp_year)':
        "internal",
      'error instanceof PaymentFillError ? `${error.message} ` : ""': "fixed",
      "error.message": "fixed",
      "input.currency": "code",
      realSite: "fixed",
    },
  },
  "fill_from_vault.ts": {
    keys: {
      filledClaims: "number",
      kind: "code",
      origin: "code",
      success: "code",
    },
    passed: {
      "browserWork()": "internal",
    },
    slots: {
      "JSON.stringify(missing.needed)": "code",
      "missing.site": "code",
    },
  },
  "fill_stand_ins.ts": {
    keys: {
      detail: "code",
      filled: "ref",
      found: "internal",
      next: "fixed",
      ref: "ref",
      site: "code",
      standIns: "internal",
    },
    passed: {
      "browserWork()": "internal",
      now: "internal",
    },
    slots: {
      detail: "code",
      ref: "ref",
      site: "code",
    },
  },
  "hand_cart_over.ts": {
    keys: {
      evidence_id: "ours",
      handed: "code",
      message: "fixed",
      next: "fixed",
      note: "fixed",
      total: "number",
    },
    passed: {
      "browserWork()": "internal",
    },
    slots: {
      '(stage.lines ?? []).join("; ") || "no lines listed"': "screened",
      host: "code",
      jobSite: "code",
      notScreenedNote: "fixed",
      site: "code",
      'stage.stage === "cart" ? "cart" : "review page"': "fixed",
      "task.id": "ours",
      total: "number",
      'unscreened ? `${notScreenedNote}\\n` : ""': "fixed",
    },
  },
  "hand_to_person.ts": {
    keys: {
      note: "fixed",
      personCommitted: "internal",
    },
    passed: {
      "browserWork()": "internal",
      run: "internal",
      summary: "screened",
      undefined: "fixed",
    },
    slots: {
      'input.reason.replace("_", " ")': "code",
      "new URL(page.url).origin": "code",
      site: "code",
      "siteOf(input.site)": "code",
    },
  },
  "hand_upi_to_app.ts": {
    keys: {
      amount: "number",
      evidence_id: "ours",
      handed: "code",
      message: "fixed",
      next: "fixed",
    },
    passed: {
      "browserWork()": "internal",
      each: "internal",
      "stack.payments.readHandOff()": "internal",
      "text.slice()": "internal",
      'total !== "" && sameAmount(total, (each.amountMinor / 100).toFixed(2))':
        "internal",
    },
    slots: {
      "String(payment.amountMinor)": "number",
      'fromCode ? ", read off its QR code," : ""': "fixed",
      jobSite: "code",
      "payment.payeeAddress": "internal",
      "payment.payeeName": "internal",
      "rupees(payment.amountMinor)": "number",
      site: "code",
      "task.id": "ours",
      'total || "no total shown"': "number",
    },
  },
  "list_vault.ts": {
    keys: {
      account: "theirs",
      available: "code",
      handle: "ours",
      kind: "code",
      label: "theirs",
    },
    passed: {
      "items.map()": "theirs",
    },
    slots: {},
  },
  "manage_browsers.ts": {
    keys: {
      browsers: "ours",
      link: "open: page address",
      next: "fixed",
      open: "code",
      opened: "code",
      session_id: "ours",
      stopped: "fixed",
      // The run's transit from its start address, kept on the run (BW51), never said.
      transit: "internal",
    },
    passed: {
      '"Browser closed."': "fixed",
      '"They have this browser now. Do nothing with it until hand_to_person returns."':
        "fixed",
      "browserWork()": "internal",
      "code.startsWith()": "internal",
      "entry !== null": "internal",
      null: "fixed",
      "port.sealShown()": "internal",
      run: "internal",
      // Their own details by kind, read from the vault server side (BW55), never said.
      "shownDetailKindsOf()": "internal",
      undefined: "fixed",
      // Their own details known by kind for the share gate, as keyed hashes (BW55), never said.
      value: "internal",
    },
    slots: {
      'decision.reasons[0]?.detail ?? "not allowed"': "fixed",
      "ownSiteOf(host)": "code",
      // A site cut short to a safe length (BW49).
      'sayableSite(host ?? "")': "code",
      "search.check_in": "theirs",
      "search.check_out": "theirs",
    },
  },
  "personal_info.ts": { keys: {}, passed: {}, slots: {} },
  "read_file.ts": { keys: {}, passed: {}, slots: {} },
  "report_options.ts": {
    keys: {
      dropped: "number",
      evidence_id: "ours",
      kept: "number",
      note: "fixed",
      options: "theirs",
    },
    passed: {
      page: "internal",
      "pageMediaOf()": "internal",
      "rowLinksOn()": "internal",
      "rowsOnLivePage()": "internal",
      undefined: "fixed",
    },
    // Its card's live send, keyed by its record, is gone with the live send (PCM25).
    slots: {},
  },
  "send_page_photo.ts": {
    keys: {
      evidence_id: "ours",
      note: "fixed",
      page_picture: "fixed",
      sent: "code",
      shows: "open: markup facts",
    },
    passed: {
      "browserWork()": "internal",
      undefined: "fixed",
    },
    slots: {
      caption: "fixed",
      'decimal?.[1] ?? "0"': "internal",
      shownWords: "internal",
      site: "code",
      whole: "internal",
    },
  },
  "share_details.ts": {
    keys: {
      bookAt: "internal",
      bookPending: "internal",
      next: "fixed",
      shared: "code",
      site: "code",
    },
    passed: {
      "browserWork()": "internal",
      "byHand()": "fixed",
      run: "internal",
      "swapByDetail()": "fixed",
      text: "internal",
    },
    slots: {
      actual: "code",
      bound: "open: commit binding",
      "feeLine(shown?.fees)": "open: commit binding",
      "input.book_total": "number",
      'named.at(-1) ?? ""': "code",
      'named.slice(0, -1).join(", ")': "code",
      "ownSiteOf(input.site)": "code",
      "personalKindsInWords(input.details)": "code",
      "repeatLine(shown?.repeat)": "open: commit binding",
      "screenLineOf(input.session_id, callId)": "fixed",
      "shown.lines": "open: commit binding",
      "shown.until": "open: commit binding",
      site: "code",
      'slotLine(runOf(input.session_id).slotsAsked?.[callId], "book")':
        "open: commit binding",
      "swapped.total": "number",
      "termsLine(shown?.terms)": "open: commit binding",
      total: "number",
      'totalIn(snapshot.text) || "no total"': "number",
      why: "fixed",
    },
  },
  "site_recipe.ts": {
    keys: {
      done: "code",
      evidence_id: "ours",
      flow: "open: recipe labels",
      flows: "open: recipe labels",
      last: "internal",
      lastStepAt: "internal",
      loop: "internal",
      next: "fixed",
      note: "screened",
      page: "screened",
      saved: "code",
      site: "code",
      slots: "open: recipe labels",
      steps: "number",
      stop: "fixed",
      url: "open: page address",
      usable: "code",
      went_through: "code",
      why: "fixed",
    },
    passed: {
      "browserWork()": "internal",
      "browsingAllowed()": "internal",
      false: "fixed",
      // Their details known by value, read by code for the share gate (BW55).
      "detailNotShared()": "internal",
      "mayShare()": "internal",
      name: "internal",
      "name !== undefined && pressCommitsByCode(target, name)": "internal",
      "port.capture()": "internal",
      "replayWords()": "fixed",
      "row.flow === flow": "internal",
      run: "internal",
      "slot.personal": "internal",
      true: "fixed",
    },
    slots: {
      "String(result.ran)": "number",
      "String(result.step + 1)": "number",
      "String(staleAfterFailures)": "number",
      "String(steps)": "number",
      '[...new Set(needs)].join(", ")': "code",
      "action.key": "code",
      'action.type === "press" ? `press, key ${action.key},` : "click,"':
        "fixed",
      "fields.button": "open: commit binding",
      'flow ?? ""': "open: recipe labels",
      "result.cause": "code",
      'result.kind ?? "details"': "code",
      "result.ref": "ref",
      'result.slot ?? "a slot"': "open: recipe labels",
      site: "code",
    },
  },
  "upload_file.ts": {
    keys: {
      evidence_id: "ours",
      file: "theirs",
      message: "fixed",
      next: "fixed",
      site: "code",
      uploaded: "code",
      url: "open: page address",
    },
    passed: {
      "browserWork()": "internal",
    },
    slots: {
      "String(Math.ceil(file.bytes.byteLength / 1024))": "number",
      "cause.message": "fixed",
      "file.name": "theirs",
      "input.confirm.file": "theirs",
      "input.confirm.site": "code",
      own: "code",
      site: "code",
      top: "code",
    },
  },
  "web_fetch.ts": { keys: {}, passed: {}, slots: {} },
  "web_search.ts": { keys: {}, passed: {}, slots: {} },
  "write_file.ts": { keys: {}, passed: {}, slots: {} },
} satisfies Readonly<Record<string, ToolTable>>;

/** Each tool's table by its file's name. */
const tables = new Map<string, ToolTable>(Object.entries(table));

const census = workerToolCensus();

describe("what the browser worker's tools hand the worker (BW43)", () => {
  it("names every tool file", () => {
    expect(census.map(({ name }) => name).toSorted()).toEqual(
      Object.keys(table).toSorted()
    );
  });

  for (const { name, census: found } of census) {
    it(`${name}: every field, value and word is in the table, and nothing gone is`, () => {
      const known = tables.get(name) ?? { keys: {}, passed: {}, slots: {} };
      for (const part of ["keys", "passed", "slots"] as const) {
        expect({ part, names: [...found[part]].toSorted() }).toEqual({
          part,
          names: Object.keys(known[part]).toSorted(),
        });
      }
    });
  }

  it("leaves no page words raw but those named open", () => {
    const open = [...tables].flatMap(([name, known]) =>
      (["keys", "passed", "slots"] as const).flatMap((part) =>
        Object.entries(known[part])
          .filter(([, carries]) => carries.startsWith("open:"))
          .map(([what, carries]) => `${name} ${part} ${what}: ${carries}`)
      )
    );
    expect(open.toSorted()).toEqual(
      [
        "computer_action.ts passed outputSchema.parse(): open: page picture",
        "browser_act.ts keys commit: open: commit binding",
        "browser_act.ts keys url: open: page address",
        "browser_act.ts slots button: open: commit binding",
        "browser_act.ts slots page.url: open: page address",
        "browser_act.ts slots pressing.shown.button: open: commit binding",
        "browser_act.ts slots shown.button: open: commit binding",
        "browser_act.ts slots underPass: open: commit binding",
        "manage_browsers.ts keys link: open: page address",
        "send_page_photo.ts keys shows: open: markup facts",
        "share_details.ts slots bound: open: commit binding",
        "share_details.ts slots feeLine(shown?.fees): open: commit binding",
        "share_details.ts slots repeatLine(shown?.repeat): open: commit binding",
        "share_details.ts slots shown.lines: open: commit binding",
        "share_details.ts slots shown.until: open: commit binding",
        'share_details.ts slots slotLine(runOf(input.session_id).slotsAsked?.[callId], "book"): open: commit binding',
        "share_details.ts slots termsLine(shown?.terms): open: commit binding",
        "site_recipe.ts keys flow: open: recipe labels",
        "site_recipe.ts keys flows: open: recipe labels",
        "site_recipe.ts keys slots: open: recipe labels",
        "site_recipe.ts keys url: open: page address",
        "site_recipe.ts slots fields.button: open: commit binding",
        'site_recipe.ts slots flow ?? "": open: recipe labels',
        'site_recipe.ts slots result.slot ?? "a slot": open: recipe labels',
        "upload_file.ts keys url: open: page address",
      ].toSorted()
    );
  });

  it("hands a fill's field as a yes or no and a length, and find_text as refs, never their words", () => {
    const act = tables.get("browser_act.ts");
    expect(act?.keys.holds).toBeUndefined();
    expect(act?.keys.took).toBe("code");
    expect(act?.keys.holds_length).toBe("number");
    expect(act?.keys.found).toBe("ref");
    expect(act?.keys.found_count).toBe("number");
    expect(act?.keys.found_lines).toBe("screened");
    const source =
      census.find(({ name }) => name === "browser_act.ts")?.source ?? "";
    expect(source).not.toMatch(/\bfound:\s*outcome\.found\b/u);
    expect(source).not.toMatch(/\bholds:\s*outcome\.holds\b/u);
  });
});
