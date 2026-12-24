const ALLOWED_KEYS = new Set([
  "schema",
  "project",
  "commit",
  "evaluatedAt",
  "status",
  "summary",
  "environment",
  "gates",
  "metrics",
  "reportPath",
]);

const ALLOWED_GATE_KEYS = new Set(["passed", "failed"]);
const VALID_STATUSES = new Set(["pass", "fail", "warn"]);
const COMMIT_RE = /^[0-9a-f]{7,40}$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = ISO_DATETIME_RE.exec(value);
  if (!match) return false;
  const [, y, m, d, hh, mm, ss, offH, offM] = match.map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
    return false;
  }
  if (!Number.isNaN(offH) && (offH > 23 || offM > 59)) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function isSafePathOrHttpsUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    return false;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
  if (value.startsWith("https://")) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname.length > 0;
    } catch {
      return false;
    }
  }
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export function validateScorecardObject(obj) {
  const errors = [];
  if (!isPlainObject(obj)) {
    return { valid: false, errors: ["Scorecard root must be a JSON object"] };
  }

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_KEYS.has(key)) errors.push(`Unknown field: "${key}"`);
  }

  if (obj.schema !== 1) {
    errors.push('Field "schema" must be the integer 1');
  }
  if (!isNonEmptyString(obj.project)) {
    errors.push('Field "project" must be a non-empty string');
  }
  if (typeof obj.commit !== "string" || !COMMIT_RE.test(obj.commit)) {
    errors.push('Field "commit" must be 7-40 lowercase hex characters');
  }
  if (!isValidIsoTimestamp(obj.evaluatedAt)) {
    errors.push(
      'Field "evaluatedAt" must be a valid ISO 8601 datetime with timezone',
    );
  }
  if (typeof obj.status !== "string" || !VALID_STATUSES.has(obj.status)) {
    errors.push('Field "status" must be one of "pass", "fail", or "warn"');
  }
  if (obj.summary !== undefined && !isNonEmptyString(obj.summary)) {
    errors.push('Optional field "summary" must be a non-empty string');
  }
  if (obj.environment !== undefined && !isNonEmptyString(obj.environment)) {
    errors.push('Optional field "environment" must be a non-empty string');
  }

  if (obj.gates !== undefined) {
    if (!isPlainObject(obj.gates)) {
      errors.push('Optional field "gates" must be an object');
    } else {
      for (const key of Object.keys(obj.gates)) {
        if (!ALLOWED_GATE_KEYS.has(key)) {
          errors.push(`Unknown field in "gates": "${key}"`);
        }
      }
      if (!Number.isInteger(obj.gates.passed) || obj.gates.passed < 0) {
        errors.push('Field "gates.passed" must be an integer >= 0');
      }
      if (!Number.isInteger(obj.gates.failed) || obj.gates.failed < 0) {
        errors.push('Field "gates.failed" must be an integer >= 0');
      }
      if (
        Number.isInteger(obj.gates.failed) &&
        obj.gates.failed > 0 &&
        obj.status !== "fail"
      ) {
        errors.push('Field "status" must be "fail" when "gates.failed" > 0');
      }
    }
  }

  if (obj.metrics !== undefined) {
    if (!Array.isArray(obj.metrics)) {
      errors.push('Optional field "metrics" must be an array of [key, value] pairs');
    } else {
      const seenKeys = new Set();
      for (const [i, pair] of obj.metrics.entries()) {
        if (!Array.isArray(pair) || pair.length !== 2) {
          errors.push(`Field "metrics[${i}]" must be a 2-element [key, value] array`);
          continue;
        }
        const [k, v] = pair;
        if (!isNonEmptyString(k)) {
          errors.push(`Field "metrics[${i}][0]" must be a non-empty string key`);
        } else if (seenKeys.has(k)) {
          errors.push(`Field "metrics" contains duplicate key "${k}"`);
        } else {
          seenKeys.add(k);
        }
        const validNumber = typeof v === "number" && Number.isFinite(v);
        const validString = isNonEmptyString(v);
        if (!validNumber && !validString) {
          errors.push(
            `Field "metrics[${i}][1]" must be a finite number or non-empty string`,
          );
        }
      }
    }
  }

  if (obj.reportPath !== undefined && !isSafePathOrHttpsUrl(obj.reportPath)) {
    errors.push(
      'Optional field "reportPath" must be a safe relative path or https:// URL',
    );
  }

  return { valid: errors.length === 0, errors };
}
