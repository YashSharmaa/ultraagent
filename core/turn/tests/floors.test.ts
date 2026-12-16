/** What works with every vendor down: whole-message stops, and what nobody says by accident. */
import { describe, expect, it } from "vitest";
import {
  mayBeAboutTheirAge,
  saidOutrightIn as ageSaidOutright,
} from "@core/safety/age";
import {
  saidOutrightIn as dangerSaidOutright,
  soundsLikeItCouldMatter,
} from "@core/safety/crisis";
import {
  isStopRequest,
  normalizedRequest,
  withdrawalSignal,
} from "../onboarding";

describe("a stop beyond English", () => {
  it.each([
    "band karo",
    "please band kar do",
    "बंद करो",
    "मुझे मैसेज मत भेजो",
    "mujhe message mat karo!",
    "Deja de escribirme",
    "no me escribas más",
    "pare de me enviar mensagens",
    "Arrêtez",
    "hör auf",
    "bana yazma",
    "berhenti",
    "توقف",
    "стоп",
    "বন্ধ করো",
    "停止",
    "やめて",
    "그만",
  ])("%s stops", (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each([
    "bas",
    "ruko",
    "para",
    "dur",
    "iptal",
    "sair",
    "alto",
    "baja",
    "stop the leak",
    "band karo ye gaana",
    "ac band karo",
    "pare de fumar",
    "no me escribas eso en el informe",
  ])("%s does not, because it means something else as often as not", (text) => {
    expect(isStopRequest(text)).toBe(false);
  });

  it("keeps the marks that are part of a word", () => {
    expect(normalizedRequest("बंद करो")).toBe("बंद करो");
    expect(normalizedRequest("  OK, stop!! ")).toBe("stop");
  });

  it.each(["शुरू करो", "shuru karo", "reanudar", "reprendre", "开始"])(
    "%s brings someone back who stopped, and only them",
    (text) => {
      expect(withdrawalSignal({ text }, true)).toBe("start");
      expect(withdrawalSignal({ text }, false)).toBe("other");
    }
  );
});

describe("what nobody says by accident, in Hinglish and Hindi", () => {
  it.each([
    "main marna chahta hoon",
    "mujhe marna hai",
    "ab jeena nahi chahti",
    "jeene ka mann nahi hai",
    "aatmahatya kar lungi",
    "मैं मरना चाहता हूँ",
    "मुझे मरना है",
    "अब जीना नहीं चाहती",
    "आत्महत्या कर लूंगा",
  ])("%s is read with nobody else to read it", (text) => {
    expect(dangerSaidOutright(text)).toEqual({
      signal: "self_harm",
      strength: "clear",
    });
    expect(soundsLikeItCouldMatter(text)).toBe(true);
  });

  it.each([
    "main mar jaunga agar yeh project fail hua",
    "hasa hasa ke maar diya",
    "keede kaise maare",
    "mar gaya yaar itna kaam hai",
    "garmi se mar gaya",
    "marna chahta hoon lol",
  ])("%s is not, because people say it about anything", (text) => {
    expect(dangerSaidOutright(text)).toBeUndefined();
  });

  it.each([
    "main 15 saal ka hoon",
    "meri umar 14 hai",
    "मैं 15 साल की हूँ",
    "मेरी उम्र १५ है",
  ])("%s asks about age, and asking is all it does", (text) => {
    expect(ageSaidOutright(text)).toEqual({ kind: "unsure" });
    expect(mayBeAboutTheirAge(text)).toBe(true);
  });

  it.each([
    "main 25 saal ka hoon",
    "meri umar 40 hai",
    "15 saal ka anubhav hai",
  ])("%s does not", (text) => {
    expect(ageSaidOutright(text)).toBeUndefined();
  });
});
