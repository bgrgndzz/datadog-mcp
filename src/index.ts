#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

function jsonParse<T>(val: unknown): T | unknown {
  if (typeof val === "string") {
    try { return JSON.parse(val); } catch { return val; }
  }
  return val;
}

const DD_API_KEY = process.env.DD_API_KEY;
const DD_APP_KEY = process.env.DD_APP_KEY;
const DD_SITE = process.env.DD_SITE || "datadoghq.com";

if (!DD_API_KEY || !DD_APP_KEY) {
  console.error(
    "DD_API_KEY and DD_APP_KEY environment variables are required"
  );
  process.exit(1);
}

const BASE_URL = `https://api.${DD_SITE}`;

async function ddRequest(
  path: string,
  options: RequestInit = {}
): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      "DD-API-KEY": DD_API_KEY!,
      "DD-APPLICATION-KEY": DD_APP_KEY!,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Datadog API error ${res.status}: ${body}`);
  }

  return res.json();
}

const server = new McpServer({
  name: "datadog-logs-mcp",
  version: "1.0.0",
});

// Search logs
server.tool(
  "search_logs",
  "Search Datadog logs using the log search syntax. Returns matching log entries with their attributes, timestamps, and metadata.",
  {
    query: z
      .string()
      .describe(
        'Log search query using Datadog log search syntax (e.g. "service:web-app status:error")'
      ),
    from: z
      .string()
      .default("now-15m")
      .describe(
        'Start time - ISO 8601 datetime or relative like "now-1h", "now-15m"'
      ),
    to: z
      .string()
      .default("now")
      .describe(
        'End time - ISO 8601 datetime or relative like "now"'
      ),
    limit: z
      .coerce.number()
      .min(1)
      .max(1000)
      .default(50)
      .describe("Max number of logs to return (1-1000, default 50)"),
    sort: z
      .enum(["timestamp", "-timestamp"])
      .default("-timestamp")
      .describe("Sort order: timestamp (oldest first) or -timestamp (newest first)"),
    indexes: z.preprocess(jsonParse, z
      .array(z.string())
      .optional()
      .describe("Specific log indexes to search. Defaults to all indexes.")),
    cursor: z
      .string()
      .optional()
      .describe(
        "Pagination cursor from a previous search result to get next page"
      ),
  },
  async ({ query, from, to, limit, sort, indexes, cursor }) => {
    const body: Record<string, unknown> = {
      filter: {
        query,
        from,
        to,
        ...(indexes && { indexes }),
      },
      sort,
      page: {
        limit,
        ...(cursor && { cursor }),
      },
    };

    const data = (await ddRequest("/api/v2/logs/events/search", {
      method: "POST",
      body: JSON.stringify(body),
    })) as {
      data?: Array<{
        id: string;
        attributes?: {
          timestamp?: string;
          status?: string;
          service?: string;
          host?: string;
          message?: string;
          attributes?: Record<string, unknown>;
          tags?: string[];
        };
      }>;
      meta?: {
        page?: { after?: string };
        elapsed?: number;
        status?: string;
        warnings?: Array<{ title?: string; detail?: string }>;
      };
    };

    const logs = (data.data || []).map((log) => {
      const attrs = log.attributes || {};
      return {
        id: log.id,
        timestamp: attrs.timestamp,
        status: attrs.status,
        service: attrs.service,
        host: attrs.host,
        message: attrs.message,
        tags: attrs.tags,
        attributes: attrs.attributes,
      };
    });

    const result: Record<string, unknown> = {
      logs,
      count: logs.length,
    };

    if (data.meta?.page?.after) {
      result.next_cursor = data.meta.page.after;
    }
    if (data.meta?.warnings?.length) {
      result.warnings = data.meta.warnings;
    }

    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  }
);

// Get a specific log by ID (uses search endpoint with narrow time window)
server.tool(
  "get_log",
  "Retrieve a specific Datadog log entry by its unique ID. Requires the approximate timestamp of the log to narrow the search.",
  {
    log_id: z.string().describe("The unique ID of the log to retrieve"),
    timestamp: z.string().describe("Approximate timestamp of the log (ISO 8601). Used to narrow the search window."),
  },
  async ({ log_id, timestamp }) => {
    const logTime = new Date(timestamp);
    const from = new Date(logTime.getTime() - 5 * 60 * 1000).toISOString();
    const to = new Date(logTime.getTime() + 5 * 60 * 1000).toISOString();

    const data = (await ddRequest("/api/v2/logs/events/search", {
      method: "POST",
      body: JSON.stringify({
        filter: { query: "*", from, to },
        page: { limit: 1000 },
        sort: "-timestamp",
      }),
    })) as {
      data?: Array<{
        id: string;
        attributes?: {
          timestamp?: string;
          status?: string;
          service?: string;
          host?: string;
          message?: string;
          attributes?: Record<string, unknown>;
          tags?: string[];
        };
      }>;
    };

    const log = (data.data || []).find((l) => l.id === log_id);

    if (!log) {
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ error: "Log not found" }, null, 2) }],
      };
    }

    const attrs = log.attributes || {};
    const result = {
      id: log.id,
      timestamp: attrs.timestamp,
      status: attrs.status,
      service: attrs.service,
      host: attrs.host,
      message: attrs.message,
      tags: attrs.tags,
      attributes: attrs.attributes,
    };

    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  }
);

// Aggregate logs
server.tool(
  "aggregate_logs",
  "Aggregate Datadog logs to compute metrics like count, avg, sum, min, max, percentiles. Supports group-by for breakdowns.",
  {
    query: z
      .string()
      .describe('Log search query (e.g. "service:web-app status:error")'),
    from: z
      .string()
      .default("now-1h")
      .describe('Start time (e.g. "now-1h", "now-24h")'),
    to: z.string().default("now").describe("End time"),
    compute: z.preprocess(jsonParse, z
      .array(
        z.object({
          aggregation: z
            .enum(["count", "avg", "sum", "min", "max", "pc75", "pc90", "pc95", "pc98", "pc99", "cardinality"])
            .describe("Aggregation type"),
          metric: z
            .string()
            .optional()
            .describe("The log attribute to aggregate on (e.g. @duration). Not needed for count."),
          interval: z
            .string()
            .optional()
            .describe("Time interval for timeseries (e.g. 5m, 1h)"),
          type: z
            .enum(["total", "timeseries"])
            .default("total")
            .describe("Whether to return a total or timeseries"),
        })
      )
      .describe("List of computations to perform")),
    group_by: z.preprocess(jsonParse, z
      .array(
        z.object({
          facet: z.string().describe("The facet/attribute to group by (e.g. @service, status)"),
          limit: z.coerce.number().default(10).describe("Max groups to return"),
          sort: z
            .object({
              type: z.enum(["measure", "alphabetical"]).default("measure").describe("Sort type: measure (by computed value) or alphabetical (by facet value)"),
              aggregation: z.string().describe("The aggregation to sort by (e.g. count)"),
              order: z.enum(["asc", "desc"]).default("desc"),
            })
            .optional()
            .describe("Sort order for groups"),
        })
      )
      .optional()
      .describe("Group results by facets/attributes")),
  },
  async ({ query, from, to, compute, group_by }) => {
    const body: Record<string, unknown> = {
      filter: { query, from, to },
      compute: compute.map((c) => ({
        aggregation: c.aggregation,
        ...(c.metric && { metric: c.metric }),
        ...(c.interval && { interval: c.interval }),
        type: c.type,
      })),
      ...(group_by && {
        group_by: group_by.map((g) => ({
          facet: g.facet,
          limit: g.limit,
          ...(g.sort && {
            sort: {
              type: g.sort.type,
              aggregation: g.sort.aggregation,
              order: g.sort.order,
            },
          }),
        })),
      }),
    };

    const data = await ddRequest("/api/v2/logs/analytics/aggregate", {
      method: "POST",
      body: JSON.stringify(body),
    });

    return {
      content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    };
  }
);


async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Datadog Logs MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
