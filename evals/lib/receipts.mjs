import fs from "node:fs";
import path from "node:path";

// Stage on the same filesystem as the receipts. Keep the old bytes until
// every rename and the final build check have succeeded.
export function publishReceipts(
  directory,
  receipts,
  checkSource,
  checkBuild,
  finish,
) {
  const stage = fs.mkdtempSync(path.join(directory, "results", "publish-"));
  const published = [];
  let keepBackups = false;
  try {
    const files = Object.entries(receipts).map(([name, receipt]) => {
      const target = path.join(directory, name);
      const next = path.join(stage, name);
      const backup = fs.existsSync(target) ? next + ".previous" : null;
      if (backup) fs.copyFileSync(target, backup);
      fs.writeFileSync(next, JSON.stringify(receipt, null, 2) + "\n");
      return { target, next, backup };
    });
    checkSource();
    for (const file of files) {
      checkBuild();
      fs.renameSync(file.next, file.target);
      published.push(file);
    }
    checkBuild();
    finish();
  } catch (error) {
    const errors = [];
    for (const { target, backup } of published.reverse()) {
      try {
        if (backup) fs.renameSync(backup, target);
        else fs.rmSync(target, { force: true });
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
    if (errors.length) {
      keepBackups = true;
      throw new AggregateError(
        [error, ...errors],
        `Receipt rollback failed. Backups in ${stage}`,
      );
    }
    throw error;
  } finally {
    if (!keepBackups) {
      try {
        fs.rmSync(stage, { recursive: true, force: true });
      } catch (error) {
        console.warn(
          "Could not remove receipt staging directory",
          stage,
          error.message,
        );
      }
    }
  }
}
