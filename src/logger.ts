import fs from "fs";
import path from "path";

// The log file lives in the "data" folder next to the project.
const dataFolder = path.join(__dirname, "..", "data");
const logFile = path.join(dataFolder, "app.log");

// Write one line to the log file (and also show it in the terminal).
// Logging must NEVER stop real work (for example a swap or a recovery), so every
// problem here (disk full, file locked, terminal closed) is swallowed.
export function log(message: string): void {
  const line = `${new Date().toISOString()}  ${message}\n`;
  try {
    fs.mkdirSync(dataFolder, { recursive: true }); // make "data" if missing
    fs.appendFileSync(logFile, line);
  } catch {
    // the log is a convenience, not a requirement
  }
  try {
    console.log(line.trim());
  } catch {
    // ignore
  }
}
