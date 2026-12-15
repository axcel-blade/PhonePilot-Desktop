#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { coreClient } from './core-client.js';
import { createMcpServer } from './server.js';

// stdout carries the MCP protocol, so nothing else may be printed there.
await createMcpServer(coreClient()).connect(new StdioServerTransport());
