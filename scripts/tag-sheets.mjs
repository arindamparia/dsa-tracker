/**
 * Tag LeetCode questions in Postgres with canonical sheet tags:
 *   - "Blind 75"
 *   - "NeetCode 150"
 *   - "Striver SDE"
 *
 * Strictly matches rows whose URL is on leetcode.com so overlapping IDs from
 * Codeforces/CSES/AtCoder/GFG are never mis-tagged.
 *
 * Usage:
 *   node scripts/tag-sheets.mjs            # dry run
 *   node scripts/tag-sheets.mjs --apply    # write tags to Postgres (idempotent)
 */
import { execSync } from "node:child_process";
import postgres from "postgres";

const SHEETS = {
  "Blind 75": [
    // Arrays & Hashing
    1, 121, 217, 238, 53, 152, 153, 33, 15, 11,
    // Sliding Window
    3, 424, 76,
    // Binary / Bit Manipulation
    371, 191, 338, 268, 190,
    // Dynamic Programming
    70, 322, 300, 1143, 139, 39, 198, 213, 91, 62, 55,
    // Graph
    133, 207, 417, 200, 128, 261, 323, 269,
    // Intervals
    57, 56, 435, 252, 253,
    // Linked List
    206, 141, 21, 23, 19, 143,
    // Matrix
    73, 54, 48, 79,
    // String
    242, 49, 20, 125, 5, 647, 271,
    // Tree
    104, 100, 226, 124, 102, 297, 572, 105, 98, 230, 235,
    // Trie
    208, 211, 212,
    // Heap
    295, 347,
  ],

  "NeetCode 150": [
    // Arrays & Hashing (9)
    217, 242, 1, 49, 347, 238, 36, 271, 128,
    // Two Pointers (5)
    125, 167, 15, 11, 42,
    // Sliding Window (6)
    121, 3, 424, 567, 76, 239,
    // Stack (7)
    20, 155, 150, 22, 739, 853, 84,
    // Binary Search (7)
    704, 74, 875, 153, 33, 981, 4,
    // Linked List (11)
    206, 21, 141, 143, 19, 138, 2, 287, 146, 23, 25,
    // Trees (15)
    226, 104, 543, 110, 100, 572, 235, 102, 199, 1448, 98, 230, 105, 124, 297,
    // Tries (3)
    208, 211, 212,
    // Heap / PQ (7)
    703, 1046, 973, 215, 621, 355, 295,
    // Backtracking (9)
    78, 39, 46, 90, 40, 79, 131, 17, 51,
    // Graphs (13)
    200, 695, 133, 994, 417, 130, 207, 210, 684, 323, 261, 127, 286,
    // Advanced Graphs (6)
    332, 1584, 743, 787, 778, 269,
    // 1-D DP (12)
    70, 746, 198, 213, 5, 647, 91, 322, 152, 139, 300, 416,
    // 2-D DP (11)
    62, 1143, 309, 518, 494, 97, 329, 115, 72, 312, 10,
    // Greedy (8)
    53, 55, 45, 134, 846, 1899, 763, 678,
    // Intervals (6)
    57, 56, 435, 252, 253, 1851,
    // Math & Geometry (8)
    48, 54, 73, 202, 66, 50, 43, 2013,
    // Bit Manipulation (7)
    136, 191, 338, 190, 268, 371, 7,
  ],

  "Striver SDE": [
    // Arrays
    73, 118, 31, 53, 75, 121, 48, 56, 88, 287, 645, 74, 50, 169, 229, 62, 493,
    // Hashing & Two Pointers
    1, 18, 128, 3, 15, 42, 26, 485,
    // Linked List
    206, 876, 21, 19, 2, 237, 160, 141, 25, 234, 142, 61, 138,
    // Greedy
    1353, 322, 860,
    // Recursion & Backtracking
    78, 90, 39, 40, 131, 60, 46, 51, 37, 139,
    // Binary Search
    704, 378, 162, 33, 4, 410, 540,
    // Heaps & Trie
    215, 295, 347, 208, 421, 1707,
    // Stacks & Queues
    225, 232, 20, 496, 146, 460, 84, 239, 155, 994, 901,
    // Strings
    151, 5, 13, 8, 14, 686, 28, 1392, 242, 38, 165,
    // Binary Trees
    94, 144, 145, 987, 104, 110, 543, 102, 103, 124, 100, 101, 114, 105, 106, 545, 297, 236, 199, 662,
    // BST
    235, 98, 700, 108, 173, 653, 538, 230, 449, 1373,
    // Graphs
    133, 207, 210, 200, 785, 1584,
    // DP
    152, 300, 1143, 72, 322, 416, 64, 139, 132, 1547, 309,
  ],
};

function getDatabaseUrl() {
  if (process.env.NEON_DATABASE_URL) return process.env.NEON_DATABASE_URL;
  return execSync("./node_modules/.bin/netlify env:get NEON_DATABASE_URL", {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

const apply = process.argv.includes("--apply");
const sql = postgres(getDatabaseUrl(), { max: 1 });

try {
  const rows = await sql`
    SELECT lc_number, name, url, COALESCE(tags, '{}') AS tags
    FROM questions
    WHERE url ILIKE '%leetcode.com%'
  `;
  const byLc = new Map(rows.map((r) => [Number(r.lc_number), r]));
  console.log(`Found ${rows.length} LeetCode questions in DB.`);

  for (const [sheetTag, idList] of Object.entries(SHEETS)) {
    const uniqueIds = [...new Set(idList)];
    const matched = uniqueIds.filter((id) => byLc.has(id));
    const missing = uniqueIds.filter((id) => !byLc.has(id));
    const toUpdate = matched.filter((id) => !(byLc.get(id).tags || []).includes(sheetTag));

    console.log(
      `[${sheetTag}] listed=${uniqueIds.length} matched=${matched.length} toAdd=${toUpdate.length} missing=${missing.length}`
    );

    if (apply && toUpdate.length > 0) {
      await sql`
        UPDATE questions
        SET tags = array_append(COALESCE(tags, '{}'), ${sheetTag})
        WHERE lc_number = ANY(${toUpdate})
          AND url ILIKE '%leetcode.com%'
          AND NOT (${sheetTag} = ANY(COALESCE(tags, '{}')))
      `;
      console.log(`  ✓ Added "${sheetTag}" to ${toUpdate.length} questions.`);
    }
  }

  if (!apply) {
    console.log("Dry run complete. Re-run with --apply to update Postgres.");
  }
} finally {
  await sql.end({ timeout: 2 });
}
