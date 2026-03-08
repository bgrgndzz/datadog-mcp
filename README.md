# datadog-logs-mcp

MCP server for querying Datadog logs. Use with Claude Code, Claude Desktop, or any MCP-compatible client.

## Setup

```json
{
  "mcpServers": {
    "datadog-logs": {
      "command": "npx",
      "args": ["-y", "datadog-logs-mcp"],
      "env": {
        "DD_API_KEY": "your-api-key",
        "DD_APP_KEY": "your-app-key",
        "DD_SITE": "datadoghq.com"
      }
    }
  }
}
```

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DD_API_KEY` | Yes | Datadog API key |
| `DD_APP_KEY` | Yes | Datadog Application key |
| `DD_SITE` | No | Datadog site (default: `datadoghq.com`). Use `datadoghq.eu`, `us3.datadoghq.com`, `us5.datadoghq.com`, etc. |

## Tools

### `search_logs`
Search logs using Datadog log search syntax with time range, sorting, and pagination.

### `get_log`
Get a specific log entry by ID.

### `aggregate_logs`
Aggregate logs with computations (count, avg, sum, min, max, percentiles) and group-by breakdowns.

### `list_indexes`
List all configured log indexes.

## License

MIT
