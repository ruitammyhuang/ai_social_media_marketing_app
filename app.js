// =====================
// CONFIG (REPLACE THESE)
// =====================
const SUPABASE_PROJECT_REF = "gmvulstojuiggxstomcq"; // my Supabase Management_System ref
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdtdnVsc3RvanVpZ2d4c3RvbWNxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjcxOTExOTMsImV4cCI6MjA4Mjc2NzE5M30.b8bXDljJkrOlQV8xEgMhGXvHOFq18V1s74Gc2vmqTew"; // anon key (public)

// Edge Function endpoints
const FUNCTIONS_BASE = `https://${SUPABASE_PROJECT_REF}.supabase.co/functions/v1`;
const IMPORT_POSTS_URL = `${FUNCTIONS_BASE}/import-posts`;
const IMPORT_LABELSETS_URL = `${FUNCTIONS_BASE}/import-labelsets`;

// =====================
// DOM ELEMENTS
// =====================
const postsFileEl = document.getElementById("postsFile");
const labelsetsFileEl = document.getElementById("labelsetsFile");
const importPostsBtn = document.getElementById("importPostsBtn");
const importLabelsetsBtn = document.getElementById("importLabelsetsBtn");

const postsStatusEl = document.getElementById("postsStatus");
const labelsetsStatusEl = document.getElementById("labelsetsStatus");
const logEl = document.getElementById("log");

// =====================
// STATE (two-step lock)
// =====================
const STATE_KEY = "marketing_import_state_v1";

function getState() {
  try {
    return JSON.parse(localStorage.getItem(STATE_KEY) || "{}");
  } catch {
    return {};
  }
}

function setState(nextState) {
  localStorage.setItem(STATE_KEY, JSON.stringify(nextState));
}

function resetState() {
  localStorage.removeItem(STATE_KEY);
}

function setPostsUnconfirmedUI() {
  postsStatusEl.textContent = "Not confirmed yet.";
  postsStatusEl.className = "status";

  labelsetsStatusEl.textContent = "Locked until Posts import is confirmed.";
  labelsetsStatusEl.className = "status bad";

  importLabelsetsBtn.disabled = true;
}

function setPostsConfirmedUI(count) {
  postsStatusEl.textContent = `Confirmed: ${count} posts imported.`;
  postsStatusEl.className = "status ok";

  labelsetsStatusEl.textContent = "Unlocked. You may import Labelsets now.";
  labelsetsStatusEl.className = "status ok";

  importLabelsetsBtn.disabled = false;
}

// =====================
// LOGGING
// =====================
function clearLog() {
  logEl.textContent = "";
}

function log(line) {
  logEl.textContent += `${line}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

// =====================
// CSV UTILITIES
// =====================
function normalizeHeader(h) {
  return String(h || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function cleanRowValues(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined || v === null) out[k] = "";
    else out[k] = String(v).trim();
  }
  return out;
}

function requireColumns(rows, requiredColumns) {
  if (!rows.length) throw new Error("CSV has no data rows.");
  const keys = new Set(Object.keys(rows[0] || {}));
  const missing = requiredColumns.filter((c) => !keys.has(c));
  if (missing.length) throw new Error(`Missing required columns: ${missing.join(", ")}`);
}

function readCsvFile(file) {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => normalizeHeader(h),
      complete: (results) => {
        if (results.errors && results.errors.length) {
          reject(new Error(results.errors.map((e) => e.message).join("; ")));
          return;
        }
        const rows = (results.data || []).map(cleanRowValues);
        resolve(rows);
      },
      error: (err) => reject(err),
    });
  });
}

// =====================
// NETWORK CALL
// =====================
async function callEdgeFunction(url, payloadArray) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(payloadArray),
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  if (!res.ok) {
    const msg = (json && (json.error || json.message)) ? (json.error || json.message) : text;
    throw new Error(msg || `HTTP ${res.status}`);
  }

  return json ?? text;
}

// =====================
// STEP 1: IMPORT POSTS
// =====================
async function importPosts() {
  const file = postsFileEl.files?.[0];
  if (!file) throw new Error("Please choose a Posts CSV file.");

  log("Reading Posts CSV...");
  const rows = await readCsvFile(file);

  // Required columns for posts
  requireColumns(rows, ["platform", "source_name", "post_content", "owner_type"]);

  // Build payload for import-posts Edge Function
  const payload = rows
    .filter((r) => r.post_content) // basic guard
    .map((r) => ({
      platform: r.platform,
      source_name: r.source_name,
      post_content: r.post_content,
      owner_type: r.owner_type,
    }));

  log(`Uploading ${payload.length} posts...`);
  const result = await callEdgeFunction(IMPORT_POSTS_URL, payload);

  log(`Posts import response: ${JSON.stringify(result)}`);

  // Option B auto-confirmation:
  // Confirm if received === processed (common response you already saw)
  const received = Number(result?.received);
  const processed = Number(result?.processed);

  if (!Number.isFinite(received) || !Number.isFinite(processed)) {
    throw new Error(`Posts import succeeded but response missing counts. Response: ${JSON.stringify(result)}`);
  }

  if (received !== processed) {
    throw new Error(`Posts import not fully processed. received=${received}, processed=${processed}`);
  }

  // Mark step 1 confirmed and unlock step 2
  setState({
    postsConfirmed: true,
    postsImportedCount: processed,
    confirmedAt: new Date().toISOString(),
  });

  setPostsConfirmedUI(processed);
  log("Posts import confirmed. Labelsets import is now unlocked.");
}

// =====================
// STEP 2: IMPORT LABELSETS
// =====================
async function importLabelsets() {
  const state = getState();
  if (!state.postsConfirmed) {
    throw new Error("Labelsets import is locked. Please import Posts first (Step 1).");
  }

  const file = labelsetsFileEl.files?.[0];
  if (!file) throw new Error("Please choose a Labelsets CSV file.");

  log("Reading Labelsets CSV...");
  const rows = await readCsvFile(file);

  // Required columns for labelsets (constraint can be constraint OR constraint_type)
  requireColumns(rows, ["post_content", "topic_type", "accomplishment", "problem", "help_needed", "emotion"]);

  const payload = rows
    .filter((r) => r.post_content) // must exist for matching
    .map((r) => ({
      // IMPORTANT: post_content is used only for matching posts.id
      // Your Edge Function should NOT insert post_content into labelsets table.
      post_content: r.post_content,

      topic_type: r.topic_type,
      accomplishment: r.accomplishment, // open coded, no codebook check
      problem: r.problem,

      // handle both column names
      constraint: r.constraint || r.constraint_type || "",

      help_needed: r.help_needed,
      emotion: r.emotion,
    }));

  log(`Uploading ${payload.length} labelsets...`);
  const result = await callEdgeFunction(IMPORT_LABELSETS_URL, payload);

  log(`Labelsets import response: ${JSON.stringify(result)}`);

  // Optional confirmation checks (based on your Edge Function output)
  if (
    result &&
    Array.isArray(result.unmatched_posts) &&
    result.unmatched_posts.length > 0
  ) {
    log("⚠ Some labelsets did NOT match posts and were NOT inserted:");
    log(`Total unmatched: ${result.unmatched_posts.length}`);
  
    result.unmatched_posts.forEach((content, index) => {
      log(`${index + 1}. ${content}`);
    });
  
    // Stop execution but keep logs visible
    throw new Error("Labelsets import incomplete. See unmatched posts above.");
  }

  log("Labelsets import complete.");
}

// =====================
// UI EVENTS
// =====================
importPostsBtn.addEventListener("click", async () => {
  clearLog();
  importPostsBtn.disabled = true;
  importLabelsetsBtn.disabled = true;

  try {
    await importPosts();
  } catch (e) {
    setPostsUnconfirmedUI();
    log(`ERROR: ${e.message || e}`);
  } finally {
    importPostsBtn.disabled = false;
  }
});

importLabelsetsBtn.addEventListener("click", async () => {
  clearLog();
  importLabelsetsBtn.disabled = true;

  try {
    await importLabelsets();
  } catch (e) {
    log(`ERROR: ${e.message || e}`);
  } finally {
    const state = getState();
    importLabelsetsBtn.disabled = !state.postsConfirmed;
  }
});

// If user changes posts file, reset confirmation (new workflow run)
postsFileEl.addEventListener("change", () => {
  resetState();
  setPostsUnconfirmedUI();
  clearLog();
  log("Posts file changed. Workflow reset. Import Posts again to confirm.");
});

// =====================
// INIT ON PAGE LOAD
// =====================
(function init() {
  clearLog();
  const state = getState();
  if (state.postsConfirmed && typeof state.postsImportedCount === "number") {
    setPostsConfirmedUI(state.postsImportedCount);
    log(`Restored state: posts confirmed (${state.postsImportedCount}).`);
  } else {
    setPostsUnconfirmedUI();
    log("Ready. Step 1: Import Posts.");
  }
})();
