import { createServer } from "node:http";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBlockSemanticsPassRequest,
  buildGraphProjectionPassRequest,
  buildHtmlExperimentPassRequest,
  buildRelationshipPassRequest,
  extractPlainTextOutput,
  extractStructuredJson,
} from "./src/lib/sqlSkill.js";
import { buildNormalizedAnalysis, inferMockAnalysis, markSqlBlocks } from "./src/lib/sqlBlocks.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
loadDotEnv(path.join(__dirname, ".env"));

const DIST_DIR = path.join(__dirname, "dist");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-5.4";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && requestUrl.pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "sql-skill-map",
        apiConfigured: Boolean(OPENAI_API_KEY),
        model: OPENAI_MODEL,
      });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/analyze") {
      const payload = await readJsonBody(req);
      const sql = String(payload.sql || "");
      const requestedMode = String(payload.mode || "auto");
      const requestedRenderMode = String(payload.renderMode || "structured");

      if (!sql.trim()) {
        return sendJson(res, 400, {
          ok: false,
          error: "SQL 不能为空",
        });
      }

      const blocks = markSqlBlocks(sql);
      const runtime = decideRuntimeMode(requestedMode);
      const { analysis, developerTrace, renderModeUsed } = await analyzeSql({
        sql,
        blocks,
        runtime,
        renderMode: requestedRenderMode,
      });

      return sendJson(res, 200, {
        ok: true,
        blocks,
        analysis,
        developerTrace,
        runtime: {
          modeRequested: requestedMode,
          modeUsed: runtime,
          renderModeRequested: requestedRenderMode,
          renderModeUsed,
          model: runtime === "live" ? OPENAI_MODEL : "mock-local",
        },
      });
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, {
        ok: false,
        error: "Method Not Allowed",
      });
    }

    return serveStaticAsset(requestUrl.pathname, res);
  } catch (error) {
    console.error(error);
    return sendJson(res, error.statusCode || 500, {
      ok: false,
      error: error.message || "Internal Server Error",
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`SQL Skill Map listening on http://${HOST}:${PORT}`);
});

async function analyzeSql({ sql, blocks, runtime, renderMode }) {
  if (runtime === "mock") {
    return {
      analysis: inferMockAnalysis(blocks),
      developerTrace: buildMockDeveloperTrace({ sql, blocks }),
      renderModeUsed: "structured",
    };
  }

  try {
    return await requestOpenAiAnalysis({ sql, blocks, renderMode });
  } catch (error) {
    console.error("Live analysis failed, falling back to mock:", error);
    const fallback = inferMockAnalysis(blocks);
    fallback.warnings.unshift(`Live 模式失败，已退回 mock：${error.message}`);
    return {
      analysis: fallback,
      developerTrace: buildLiveFailureDeveloperTrace({
        sql,
        blocks,
        error,
      }),
      renderModeUsed: "structured",
    };
  }
}

async function requestOpenAiAnalysis({ sql, blocks, renderMode }) {
  const relationshipRequest = buildRelationshipPassRequest({
    sql,
    blocks,
    model: OPENAI_MODEL,
  });
  const relationshipPass = await requestStructuredPass("relationship_pass", relationshipRequest);

  const semanticsRequest = buildBlockSemanticsPassRequest({
    sql,
    blocks,
    relationships: relationshipPass.parsed,
    model: OPENAI_MODEL,
  });
  const semanticsPass = await requestStructuredPass("block_semantics_pass", semanticsRequest);

  const graphRequest = buildGraphProjectionPassRequest({
    sql,
    blocks,
    relationships: relationshipPass.parsed,
    semantics: semanticsPass.parsed,
    model: OPENAI_MODEL,
  });
  const graphPass = await requestStructuredPass("graph_projection_pass", graphRequest);

  const analysis = buildNormalizedAnalysis({
    blocks,
    relationshipPass: relationshipPass.parsed,
    semanticsPass: semanticsPass.parsed,
    graphPass: graphPass.parsed,
  });

  const passes = [relationshipPass.debug, semanticsPass.debug, graphPass.debug];
  let renderModeUsed = "structured";

  if (renderMode === "llm-html") {
    try {
      const htmlRequest = buildHtmlExperimentPassRequest({
        sql,
        blocks,
        relationships: relationshipPass.parsed,
        semantics: semanticsPass.parsed,
        graph: graphPass.parsed,
        model: OPENAI_MODEL,
      });
      const htmlPass = await requestTextPass("html_experiment_pass", htmlRequest);
      analysis.html_experiment = {
        html_fragment: htmlPass.text,
      };
      passes.push(htmlPass.debug);
      renderModeUsed = "llm-html";
    } catch (error) {
      analysis.warnings.unshift(`LLM HTML 实验渲染失败，已回退结构化画布：${error.message}`);
      passes.push({
        pass: "html_experiment_pass_failed",
        request: error?.debug?.request || {
          note: "The HTML experiment request failed before a usable fragment was produced.",
        },
        response: {
          status: error?.debug?.status || 0,
          ...(error?.debug?.response || {}),
        },
        parsed: {
          error: error?.message || "Unknown HTML experiment failure.",
        },
      });
    }
  }

  return {
    analysis,
    developerTrace: {
      mode: "live",
      passes,
    },
    renderModeUsed,
  };
}

async function requestStructuredPass(passName, body) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "OpenAI request failed");
    error.statusCode = 502;
    error.debug = {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: sanitizeDeveloperResponse(payload),
      status: response.status,
    };
    throw error;
  }

  let parsed;
  try {
    parsed = extractStructuredJson(payload);
  } catch (error) {
    error.debug = {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: {
        ...sanitizeDeveloperResponse(payload),
        raw_output_text: error.rawOutputText || "",
      },
      status: response.status,
    };
    throw error;
  }

  return {
    parsed,
    debug: {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: sanitizeDeveloperResponse(payload),
      parsed,
    },
  };
}

async function requestTextPass(passName, body) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "OpenAI request failed");
    error.statusCode = 502;
    error.debug = {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: sanitizeDeveloperResponse(payload),
      status: response.status,
    };
    throw error;
  }

  let text;
  try {
    text = extractPlainTextOutput(payload);
  } catch (error) {
    error.debug = {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: sanitizeDeveloperResponse(payload),
      status: response.status,
    };
    throw error;
  }

  return {
    text,
    debug: {
      pass: passName,
      request: sanitizeDeveloperRequest(body),
      response: sanitizeDeveloperResponse(payload),
      parsed: {
        html_fragment: text,
      },
    },
  };
}

function buildMockDeveloperTrace({ sql, blocks, failure = "" }) {
  return {
    mode: "mock",
    passes: [
      {
        pass: "block_identification_local",
        request: {
          note: "Local-only block slicing. No LLM request was made.",
          raw_sql: sql,
        },
        response: {
          blocks: blocks.map((block) => ({
            block_id: block.id,
            label: block.label,
            kind: block.kind,
            start: block.start,
            end: block.end,
            text: block.text,
          })),
          warning: failure || "Mock mode only returns block anchors. Relationships are intentionally omitted.",
        },
        parsed: {
          blocks: blocks.map((block) => ({
            block_id: block.id,
            label: block.label,
            kind: block.kind,
          })),
        },
      },
    ],
  };
}

function buildLiveFailureDeveloperTrace({ sql, blocks, error }) {
  const fallbackTrace = buildMockDeveloperTrace({
    sql,
    blocks,
    failure: error?.message || "Live request failed.",
  });

  return {
    mode: "live_fallback",
    passes: [
      {
        pass: "live_failure",
        request: error?.debug?.request || {
          note: "The live request failed before a structured pass completed.",
        },
        response: {
          status: error?.debug?.status || 0,
          ...(error?.debug?.response || {}),
        },
        parsed: {
          error: error?.message || "Unknown live failure.",
        },
      },
      ...fallbackTrace.passes,
    ],
  };
}

function sanitizeDeveloperRequest(body) {
  return JSON.parse(JSON.stringify(body));
}

function sanitizeDeveloperResponse(payload) {
  return {
    id: payload?.id || "",
    status: payload?.status || "",
    incomplete_details: payload?.incomplete_details || null,
    model: payload?.model || "",
    output: payload?.output || [],
    usage: payload?.usage || null,
  };
}

function decideRuntimeMode(requestedMode) {
  if (requestedMode === "mock") {
    return "mock";
  }
  if (requestedMode === "live") {
    return OPENAI_API_KEY ? "live" : "mock";
  }
  return OPENAI_API_KEY ? "live" : "mock";
}

async function serveStaticAsset(pathname, res) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(DIST_DIR, safePath));

  if (!filePath.startsWith(DIST_DIR)) {
    return sendJson(res, 403, {
      ok: false,
      error: "Forbidden",
    });
  }

  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      return serveHtmlFallback(res);
    }

    const ext = path.extname(filePath).toLowerCase();
    const file = await fs.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable",
    });
    res.end(file);
  } catch {
    return serveHtmlFallback(res);
  }
}

async function serveHtmlFallback(res) {
  const html = await fs.readFile(path.join(DIST_DIR, "index.html"));
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  res.end(html);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function loadDotEnv(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8");
    raw.split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return;
      }

      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex <= 0) {
        return;
      }

      const key = trimmed.slice(0, separatorIndex).trim();
      if (!key || process.env[key] !== undefined) {
        return;
      }

      let value = trimmed.slice(separatorIndex + 1).trim();
      if (
        (value.startsWith("\"") && value.endsWith("\"")) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    });
  } catch (error) {
    if (error?.code !== "ENOENT") {
      console.warn(`Failed to load .env from ${filePath}:`, error.message);
    }
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let byteLength = 0;

    req.on("data", (chunk) => {
      byteLength += chunk.length;
      if (byteLength > MAX_BODY_BYTES) {
        const error = new Error("Request body too large");
        error.statusCode = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        resolve(rawBody ? JSON.parse(rawBody) : {});
      } catch {
        const error = new Error("Invalid JSON payload");
        error.statusCode = 400;
        reject(error);
      }
    });

    req.on("error", reject);
  });
}
