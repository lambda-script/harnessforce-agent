import { writeFileSync } from "node:fs";
// 起動されたことをfileに書き、しばらく生きる。
writeFileSync(process.argv[2], `${process.pid}\n`);
setTimeout(() => {}, Number(process.argv[3] ?? 15000));
