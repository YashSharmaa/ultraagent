/**
 * The product's letter layout (WLM20): one short note from the deployment's team, as an email's
 * HTML and its plain text, from the words a caller gives. The look is the brand's world (`../brand/page.ts`'s
 * tokens): soft paper, ink words, the name in spaced capitals with its orange dot, a serif
 * signature, and one dark pill when there is an action. Every style is inline, because many mail
 * apps strip a `<style>` block; the one block here only adds the phone sizes and the dark scheme,
 * and the letter reads right without it. Tables carry the layout, as every mail app draws them.
 *
 * Every value is text: it is escaped where it goes into HTML, and a link's address is written only
 * into an `href`, and only when it parses as an https address; otherwise the label stays as plain
 * text. No picture, script, stylesheet or font is fetched. Pure: no clock, no network, no file.
 */
import { worldColours } from "../brand/page";

export interface LetterLink {
  readonly label: string;
  readonly url: string;
}
export interface Letter {
  readonly brand: string; // the product's name, set as the wordmark
  readonly preheader: string; // hidden in the letter, shown by an inbox beside the subject
  readonly greeting: string; // "Hello,"
  readonly paragraphs: readonly string[];
  readonly highlight?: string | undefined; // one line set apart from the rest (the aim), after the paragraphs
  readonly action?: LetterLink | undefined; // one button, or none (the waitlist's note has none)
  readonly actionNote?: string | undefined; // one short muted line under the button (WLA6)
  readonly signoff: string; // "With thanks,"
  readonly signature: string; // "The team"
  readonly role: string; // the product's name
  readonly footer: readonly {
    readonly text: string;
    readonly link?: LetterLink | undefined;
  }[];
}

const light = worldColours.light;
const dark = worldColours.dark;
/** The footer's hairline: ink at 12% over the ground, mixed in advance, light then dark. */
const line = { light: "#ded7c7", dark: "#302d29" } as const;

const sans =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const serif = "Georgia, 'Times New Roman', serif";
const table = `role="presentation" cellpadding="0" cellspacing="0" border="0"`;

/** A value as HTML text or as an attribute's value: every character that could start markup. */
function escaped(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escaped, with the last two words held together, so no line ends on one word alone. */
function keptTogether(value: string) {
  return escaped(value).replace(/ (\S+)$/, "&nbsp;$1");
}

/** The address as the parser writes it, when it is an https address, else nothing. */
function httpsAddress(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** The brand in spaced capitals, split where its two words meet: a name written as one becomes two. */
function wordmark(brand: string) {
  return escaped(
    brand.replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase()
  ).replace(/ /g, "&nbsp;");
}

const schemeAndPhoneRules = `<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media screen and (max-width: 520px) {
    .pad { padding-left: 24px !important; padding-right: 24px !important; }
    .air-top { height: 40px !important; line-height: 40px !important; }
    .air-mark { height: 56px !important; line-height: 56px !important; }
    .hl { font-size: 21px !important; line-height: 29px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .bg { background-color: ${dark.ground} !important; }
    .ink { color: ${dark.ink} !important; }
    .soft, .soft a { color: ${dark.soft} !important; }
    .rule { background-color: ${line.dark} !important; }
    .dot { background-color: ${dark.orange} !important; }
    .btn { background-color: ${dark.action} !important; border-color: ${dark.action} !important; }
    .btn a { color: ${dark.on} !important; }
  }
  [data-ogsb] .bg { background-color: ${dark.ground} !important; }
  [data-ogsc] .ink { color: ${dark.ink} !important; }
  [data-ogsc] .soft, [data-ogsc] .soft a { color: ${dark.soft} !important; }
  [data-ogsb] .btn { background-color: ${dark.action} !important; }
  [data-ogsc] .btn a { color: ${dark.on} !important; }
</style>`;

function spacer(height: number, className?: string) {
  const named = className ? ` class="${className}"` : "";
  return `<tr><td${named} height="${String(height)}" style="height:${String(height)}px;line-height:${String(height)}px;font-size:0;mso-line-height-rule:exactly;">&nbsp;</td></tr>`;
}

function bodyRow(text: string) {
  return `<tr><td class="ink" style="padding:0 0 22px 0;font-family:${sans};font-size:17px;line-height:28px;font-weight:400;color:${light.ink};">${keptTogether(text)}</td></tr>`;
}

function actionRow(action: LetterLink) {
  const url = httpsAddress(action.url);
  const label = `font-family:${sans};font-size:16px;line-height:20px;font-weight:600;color:${light.on};`;
  const inner = url
    ? `<a href="${escaped(url)}" target="_blank" style="display:inline-block;padding:15px 30px;${label}text-decoration:none;border-radius:999px;">${escaped(action.label)}&nbsp;&nbsp;&rarr;</a>`
    : `<span style="display:inline-block;padding:15px 30px;${label}">${escaped(action.label)}</span>`;
  return `<tr><td style="padding:6px 0 22px 0;">
  <table ${table} style="border-collapse:separate;"><tr>
    <td class="btn" bgcolor="${light.action}" style="background-color:${light.action};border:1px solid ${light.action};border-radius:999px;mso-padding-alt:15px 30px;">${inner}</td>
  </tr></table>
</td></tr>`;
}

function actionNoteRow(note: string) {
  return `<tr><td class="soft" style="padding:0 0 8px 0;font-family:${sans};font-size:14px;line-height:22px;color:${light.soft};">${escaped(note)}</td></tr>`;
}

function highlightRow(highlight: string | undefined) {
  return highlight
    ? `<tr><td class="ink hl" style="padding:18px 0 40px 0;font-family:${sans};font-size:24px;line-height:32px;font-weight:700;letter-spacing:-0.015em;color:${light.ink};text-wrap:balance;">${keptTogether(highlight)}</td></tr>`
    : `<tr><td style="padding:0 0 18px 0;font-size:0;line-height:0;">&nbsp;</td></tr>`;
}

function footerHtml(footer: Letter["footer"]) {
  return footer
    .map((item) => {
      const url = item.link ? httpsAddress(item.link.url) : undefined;
      const link = item.link
        ? url
          ? `<a href="${escaped(url)}" target="_blank" style="color:${light.soft};text-decoration:underline;">${escaped(item.link.label)}</a>`
          : escaped(item.link.label)
        : "";
      return [escaped(item.text), link].filter(Boolean).join(" ");
    })
    .join("<br>\n        ");
}

function letterHtml(letter: Letter) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escaped(letter.brand)}</title>
${schemeAndPhoneRules}
</head>
<body class="bg" style="margin:0;padding:0;width:100%;background-color:${light.ground};-webkit-text-size-adjust:100%;text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${light.ground};">${escaped(letter.preheader)}${"&#847;&zwnj;&nbsp;".repeat(60)}</div>
<table ${table} class="bg" width="100%" bgcolor="${light.ground}" style="width:100%;background-color:${light.ground};">
<tr><td align="center" style="padding:0;">
  <table ${table} width="600" style="width:100%;max-width:600px;">
  <tr><td class="pad" style="padding:0 32px;">
    <table ${table} width="100%" style="width:100%;">
      ${spacer(64, "air-top")}
      <tr><td style="padding:0;">
        <table ${table}><tr>
          <td class="ink" style="font-family:${sans};font-size:13px;line-height:16px;font-weight:800;letter-spacing:0.16em;color:${light.ink};white-space:nowrap;">${wordmark(letter.brand)}</td>
          <td valign="top" style="padding:0 0 0 3px;font-size:0;line-height:0;">
            <table ${table}><tr><td class="dot" width="6" height="6" bgcolor="${light.orange}" style="width:6px;height:6px;background-color:${light.orange};border-radius:3px;font-size:0;line-height:0;">&nbsp;</td></tr></table>
          </td>
        </tr></table>
      </td></tr>
      ${spacer(104, "air-mark")}
      ${bodyRow(letter.greeting)}
      ${letter.paragraphs.map(bodyRow).join("\n")}
      ${letter.action ? actionRow(letter.action) : ""}
      ${letter.action && letter.actionNote ? actionNoteRow(letter.actionNote) : ""}
      ${highlightRow(letter.highlight)}
      <tr><td class="ink" style="padding:0 0 4px 0;font-family:${sans};font-size:17px;line-height:28px;color:${light.ink};">${escaped(letter.signoff)}</td></tr>
      <tr><td class="ink" style="padding:0 0 4px 0;font-family:${serif};font-style:italic;font-size:28px;line-height:36px;font-weight:400;color:${light.ink};">${escaped(letter.signature)}</td></tr>
      <tr><td class="soft" style="padding:0;font-family:${sans};font-size:14px;line-height:22px;color:${light.soft};">${escaped(letter.role)}</td></tr>
      ${spacer(72)}
      <tr><td class="rule" height="1" bgcolor="${line.light}" style="height:1px;line-height:1px;font-size:0;background-color:${line.light};">&nbsp;</td></tr>
      <tr><td class="soft" style="padding:20px 0 56px 0;font-family:${sans};font-size:13px;line-height:21px;color:${light.soft};">
        ${footerHtml(letter.footer)}
      </td></tr>
    </table>
  </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>
`;
}

/** The same words in order, one empty line between blocks; a link as "label: url", https only. */
function letterText(letter: Letter) {
  const blocks: string[] = [letter.greeting, ...letter.paragraphs];
  if (letter.action) {
    const url = httpsAddress(letter.action.url);
    blocks.push(url ? `${letter.action.label}:\n${url}` : letter.action.label);
    if (letter.actionNote) blocks.push(letter.actionNote);
  }
  if (letter.highlight) blocks.push(letter.highlight);
  blocks.push(`${letter.signoff}\n${letter.signature}\n${letter.role}`);
  const footer = letter.footer.map((item) => {
    const url = item.link ? httpsAddress(item.link.url) : undefined;
    const link = item.link
      ? url
        ? `${item.link.label}: ${url}`
        : item.link.label
      : "";
    return [item.text, link].filter(Boolean).join(" ");
  });
  blocks.push(`--\n${footer.join("\n")}`);
  return `${blocks.join("\n\n")}\n`;
}

/** The letter as an email: its HTML and its plain text, the same words in the same order. */
export function letterEmail(letter: Letter) {
  return { html: letterHtml(letter), text: letterText(letter) } as const;
}
