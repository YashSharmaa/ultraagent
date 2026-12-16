/**
 * A fake of Ozonetel's KooKoo as its developer docs describe it: `outbound.php` answering with
 * a queue status and the UCID, the CallControl `Disconnect` API, and the outbound callback.
 */
import type { WireRequest } from "@tests/helpers/telephony/contract";

export const ozonetelEnv = {
  OZONETEL_API_KEY: "ab".repeat(10),
  OZONETEL_PHONE_NUMBER: "+914000000000",
  OZONETEL_WEBHOOK_SECRET: "ozonetel-webhook-secret-for-tests",
  OZONETEL_SIP_NUMBER: "524431",
};

export interface OzonetelFakeCall {
  readonly ucid: string;
  readonly query: URLSearchParams;
  ended: boolean;
}

export class FakeOzonetel {
  readonly calls: OzonetelFakeCall[] = [];
  onDisconnect: (call: OzonetelFakeCall) => void = () => undefined;

  respond = (request: WireRequest): Response => {
    const url = new URL(request.url);
    const query = url.searchParams;
    if (query.get("api_key") !== ozonetelEnv.OZONETEL_API_KEY) {
      return new Response(
        "<response><status>error</status><message>Authentication failed</message></response>",
        { status: 200 }
      );
    }
    if (
      url.hostname === "in1-cpaas.ozonetel.com" &&
      url.pathname === "/outbound/outbound.php"
    ) {
      if (
        query.get("outbound_version") !== "2" ||
        !/^\d{10}$/u.test(query.get("phone_no") ?? "")
      ) {
        return new Response(
          "<response><status>error</status><message>Invalid request</message></response>"
        );
      }
      const ucid = `2127580650145${String(8167 + this.calls.length)}`;
      this.calls.push({ ucid, query, ended: false });
      return new Response(
        `<response><status>queued</status><message>${ucid}</message></response>`,
        {
          headers: { "content-type": "text/xml" },
        }
      );
    }
    if (
      url.hostname === "in-ccaas.ozonetel.com" &&
      url.pathname === "/api/v1/CallControl/Disconnect"
    ) {
      if (request.headers.authorization !== ozonetelEnv.OZONETEL_API_KEY)
        return new Response("", { status: 401 });
      const call = this.calls.find((item) => item.ucid === query.get("ucid"));
      if (
        call === undefined ||
        query.get("phoneno") !== call.query.get("phone_no")
      ) {
        return Response.json({ status: "error" }, { status: 400 });
      }
      call.ended = true;
      this.onDisconnect(call);
      return Response.json({ status: "success" });
    }
    return new Response("", { status: 404 });
  };

  /** The final record KooKoo posts to the callback URL. */
  callback(call: OzonetelFakeCall, fields: Record<string, string>) {
    return {
      url: call.query.get("callback_url") ?? "",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      rawBody: new URLSearchParams({
        sid: call.ucid,
        phone_no: call.query.get("phone_no") ?? "",
        caller_id: call.query.get("caller_id") ?? "",
        dial_did: "914000000000",
        ...fields,
      }).toString(),
    };
  }
}
