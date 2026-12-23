// readdir({ recursive: true }) returns paths with the OS separator ("src\csv.js" on Windows). Lists compared to forward-slash expectations go through this.
export const toPosix = (p: string): string => p.replace(/\\/g, "/");
