/** Entry point: the devkit's board CLI (packages/devkit/src/board/board.ts), run against this repo's devkit.config.json `board`. */
import { fileURLToPath } from 'node:url';

import { main } from '../../packages/devkit/src/board/board.ts';

try {
	process.exit(main(process.argv.slice(2), fileURLToPath(new URL('../..', import.meta.url))));
} catch (err) {
	console.error((err as Error).message);
	process.exit(2);
}
