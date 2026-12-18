import path from 'path';
import { utilityProcess } from 'electron';
import type { ArchiveWorkerMessage } from '../../archive-worker';

/** Extracts an archive of any format 7-Zip can read, such as zip, rar and 7z */
export default function extractArchive(
  archive: string,
  destination: string,
  signal: AbortSignal,
  progress: ProgressReporter,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = utilityProcess.fork(
      path.join(__dirname, 'archive-worker.js'),
      [archive, destination],
      { serviceName: 'Archive Extraction', stdio: 'ignore' },
    );

    let result: ArchiveWorkerMessage | undefined;
    const cancel = () => worker.kill();
    signal.addEventListener('abort', cancel);
    worker.on('message', (message: ArchiveWorkerMessage) => {
      if (message.progress !== undefined) {
        progress(message.progress);
      } else {
        result = message;
        worker.kill();
      }
    });
    // Only now are its files closed
    worker.on('exit', () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) {
        reject(signal.reason);
      } else if (result?.isDone) {
        resolve();
      } else {
        reject(new Error(`Could not extract the archive. ${result?.error ?? 'It stopped early'}`));
      }
    });
  });
}
