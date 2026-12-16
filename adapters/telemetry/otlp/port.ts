/**
 * OTLP over HTTP with JSON, which any collector takes and which needs no SDK. Our names are
 * turned into the conventions' names here and only here, at the moment of export.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { spanAttributeNames } from "@core/ports/telemetry";
import type {
  MetricPoint,
  SpanAttributeName,
  SpanRecord,
  TelemetryPort,
} from "@core/ports/telemetry";
import {
  exportedAttributeName,
  exportedMetricName,
  exportedSpanName,
  operationOf,
  pinnedConventionsCommit,
} from "./mapping";

const requestLimitMs = 10_000;
const scope = { name: "agent", version: pinnedConventionsCommit } as const;

const otlpValueSchema = z.union([
  z.boolean().transform((boolValue) => ({ boolValue })),
  z.int().transform((value) => ({ intValue: String(value) })),
  z.number().transform((doubleValue) => ({ doubleValue })),
  z.string().transform((stringValue) => ({ stringValue })),
]);

type AttributeValue = string | number | boolean;

function keyValue(key: string, value: AttributeValue) {
  return { key, value: otlpValueSchema.parse(value) };
}

/** A field left undefined has nothing to say, so it does not go on the wire. */
function keyValues(
  fields: Readonly<Record<string, AttributeValue | undefined>>,
  exportedName: (name: string) => string
) {
  return Object.entries(fields).flatMap(([name, value]) =>
    value === undefined ? [] : [keyValue(exportedName(name), value)]
  );
}

function isAttributeName(name: string): name is SpanAttributeName {
  return spanAttributeNames.some((known) => known === name);
}

function attributeKey(name: string) {
  return isAttributeName(name) ? exportedAttributeName(name) : `agent.${name}`;
}

function spanBody(span: SpanRecord) {
  const operation = operationOf(span.name);
  const attributes = keyValues(span.attributes, attributeKey);
  const startNanos = BigInt(Math.round(span.startedAt)) * 1_000_000n;
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: exportedSpanName(span.name, span.attributes),
    kind: 1,
    startTimeUnixNano: startNanos.toString(),
    endTimeUnixNano: (
      startNanos +
      BigInt(Math.round(span.durationMs)) * 1_000_000n
    ).toString(),
    attributes: [
      ...attributes,
      ...(operation ? [keyValue("gen_ai.operation.name", operation)] : []),
      ...(span.errorTag ? [keyValue("error.type", span.errorTag)] : []),
    ],
    // `2` is an error in the wire format. Nothing here carries a message: only the tag above.
    status: { code: span.outcome === "failed" ? 2 : 1 },
  };
}

function metricBody(point: MetricPoint) {
  const attributes = keyValues(point.labels, (name) => name);
  return {
    name: exportedMetricName(point.name),
    gauge: {
      dataPoints: [
        {
          attributes,
          timeUnixNano: (BigInt(Math.round(point.at)) * 1_000_000n).toString(),
          asDouble: point.value,
        },
      ],
    },
  };
}

function parseHeaders(raw: string | undefined) {
  if (!raw) return {};
  return Object.fromEntries(
    raw.split(",").flatMap((pair) => {
      const at = pair.indexOf("=");
      return at === -1
        ? []
        : [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()] as const];
    })
  );
}

export function createOtlpTelemetryPort(deps: AdapterDeps): TelemetryPort {
  const endpoint = () => {
    const base = deps.env.TELEMETRY_OTLP_ENDPOINT;
    if (!base) {
      throw new PortError(
        "telemetry.otlp_not_configured",
        "TELEMETRY_OTLP_ENDPOINT is not set.",
        { retryable: true }
      );
    }
    return base.replace(/\/$/u, "");
  };
  const post = async (path: string, body: string, ctl: Ctl) => {
    const response = await deps.fetch(`${endpoint()}${path}`, {
      method: "POST",
      headers: {
        ...parseHeaders(deps.env.TELEMETRY_OTLP_HEADERS),
        "content-type": "application/json",
      },
      body,
      // A redirect would send this somewhere nobody attested to.
      redirect: "error",
      signal: AbortSignal.any([
        ctl.signal,
        AbortSignal.timeout(requestLimitMs),
      ]),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new PortError(
        "telemetry.otlp_status",
        `The collector answered ${String(response.status)}.`,
        { retryable: response.status >= 500 }
      );
    }
  };
  return {
    async exportSpans(spans, ctl) {
      if (spans.length === 0) return;
      await post(
        "/v1/traces",
        JSON.stringify({
          resourceSpans: [
            {
              resource: { attributes: [keyValue("service.name", "agent")] },
              scopeSpans: [{ scope, spans: spans.map(spanBody) }],
            },
          ],
        }),
        ctl
      );
    },
    async exportMetrics(points, ctl) {
      if (points.length === 0) return;
      await post(
        "/v1/metrics",
        JSON.stringify({
          resourceMetrics: [
            {
              resource: { attributes: [keyValue("service.name", "agent")] },
              scopeMetrics: [{ scope, metrics: points.map(metricBody) }],
            },
          ],
        }),
        ctl
      );
    },
  };
}
