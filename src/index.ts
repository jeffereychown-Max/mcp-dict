#!/usr/bin/env node
/**
 * mcp-dict — Dictionary, thesaurus, and rhymes via Free Dictionary API + Datamuse.
 * Built by dpm (digital product mill). MIT License.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const USER_AGENT = "mcp-dict/0.1.0 (https://github.com/jeffereychown-Max/mcp-dict)";

const TOOLS = [
  {
    name: "define",
    description: "Get definitions, parts of speech, and example usage for an English word (Free Dictionary API).",
    inputSchema: {
      type: "object",
      properties: { word: { type: "string" } },
      required: ["word"],
    },
  },
  {
    name: "synonyms",
    description: "Find synonyms for a word, optionally constrained to those that sound similar to or rhyme with another word.",
    inputSchema: {
      type: "object",
      properties: {
        word: { type: "string" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
      required: ["word"],
    },
  },
  {
    name: "antonyms",
    description: "Find antonyms (words with opposite meaning).",
    inputSchema: {
      type: "object",
      properties: {
        word: { type: "string" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
      required: ["word"],
    },
  },
  {
    name: "rhymes",
    description: "Find words that rhyme with the given word. Use 'near_rhymes: true' for slant rhymes (approximate).",
    inputSchema: {
      type: "object",
      properties: {
        word: { type: "string" },
        near_rhymes: { type: "boolean", default: false },
        limit: { type: "integer", default: 30, minimum: 1, maximum: 100 },
      },
      required: ["word"],
    },
  },
  {
    name: "similar_meaning",
    description: "Find words with similar meaning (semantic neighbors). Returns up to N words ranked by similarity.",
    inputSchema: {
      type: "object",
      properties: {
        word_or_phrase: { type: "string", description: "A single word or a short phrase" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
      required: ["word_or_phrase"],
    },
  },
  {
    name: "fill_blank",
    description: "Find words that fit a fill-in-the-blank pattern. Use '?' for unknown letters (e.g., 'h?llo' or 'c?t').",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Pattern with '?' as wildcard for single letter" },
        limit: { type: "integer", default: 30, minimum: 1, maximum: 100 },
      },
      required: ["pattern"],
    },
  },
];

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

async function datamuse(params: Record<string, string | number>): Promise<any[]> {
  const qs = new URLSearchParams(params as any).toString();
  return fetchJson(`https://api.datamuse.com/words?${qs}`);
}

const tools: Record<string, (args: any) => Promise<any>> = {
  async define({ word }) {
    try {
      const data = await fetchJson(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.trim())}`,
      );
      if (!Array.isArray(data) || data.length === 0) {
        return { word, found: false };
      }
      const entries = data.map((d: any) => ({
        word: d.word,
        phonetic: d.phonetic,
        meanings: (d.meanings ?? []).map((m: any) => ({
          part_of_speech: m.partOfSpeech,
          definitions: (m.definitions ?? []).slice(0, 3).map((def: any) => ({
            definition: def.definition,
            example: def.example,
          })),
          synonyms: m.synonyms?.slice(0, 5),
          antonyms: m.antonyms?.slice(0, 5),
        })),
      }));
      return { word, found: true, entries };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("404")) return { word, found: false };
      throw err;
    }
  },

  async synonyms({ word, limit = 20 }) {
    const results = await datamuse({ rel_syn: word, max: limit });
    return {
      word,
      count: results.length,
      synonyms: results.map((r: any) => ({ word: r.word, score: r.score })),
    };
  },

  async antonyms({ word, limit = 20 }) {
    const results = await datamuse({ rel_ant: word, max: limit });
    return {
      word,
      count: results.length,
      antonyms: results.map((r: any) => ({ word: r.word, score: r.score })),
    };
  },

  async rhymes({ word, near_rhymes = false, limit = 30 }) {
    const key = near_rhymes ? "rel_nry" : "rel_rhy";
    const results = await datamuse({ [key]: word, max: limit });
    return {
      word,
      type: near_rhymes ? "near_rhyme" : "perfect_rhyme",
      count: results.length,
      rhymes: results.map((r: any) => ({ word: r.word, score: r.score, syllables: r.numSyllables })),
    };
  },

  async similar_meaning({ word_or_phrase, limit = 20 }) {
    const results = await datamuse({ ml: word_or_phrase, max: limit });
    return {
      query: word_or_phrase,
      count: results.length,
      results: results.map((r: any) => ({ word: r.word, score: r.score, tags: r.tags })),
    };
  },

  async fill_blank({ pattern, limit = 30 }) {
    // Datamuse uses '?' as wildcard for single letter
    const results = await datamuse({ sp: pattern, max: limit });
    return {
      pattern,
      count: results.length,
      matches: results.map((r: any) => ({ word: r.word, score: r.score })),
    };
  },
};

const server = new Server(
  { name: "mcp-dict", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const fn = tools[name];
  if (!fn) {
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
  try {
    const result = await fn(args ?? {});
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("mcp-dict running on stdio");
