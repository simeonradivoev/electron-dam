import { DragEvent } from 'react';

/**
 * Starts dragging files of the project out of the app, into Unity or a folder for example. Use it
 * as the `onDragStart` of a `draggable` element.
 */
export default function startFileDrag(event: DragEvent, paths: string[]) {
  // Electron starts its own drag instead, with the files themselves
  event.preventDefault();
  event.stopPropagation();
  window.api.startFileDrag(paths);
}
