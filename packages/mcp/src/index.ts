#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { OpenScrumClient, OpenScrumError, readConfig } from './client.ts';
import { createServer } from './server.ts';

try {
  const { url, token } = readConfig(process.env);
  // Over stdio, standard output carries the protocol, so anything we say goes to standard error.
  await createServer(new OpenScrumClient(url, token)).connect(new StdioServerTransport());
  console.error(`OpenSCRUM MCP server running, talking to ${new URL(url).origin}`);
} catch (error) {
  console.error(error instanceof OpenScrumError ? error.message : 'The OpenSCRUM MCP server could not start.');
  process.exit(1);
}
