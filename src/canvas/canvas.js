// The drawing surface for canvas notes: Excalidraw, wrapped so the rest of the
// app (plain JavaScript) never touches React. Bundled by build/canvas.js and
// loaded only when a canvas is opened.
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, MainMenu, exportToBlob, getSceneVersion, getTextFromElements, restoreElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

const live = (elements) => elements.filter((el) => !el.isDeleted);
const MAX_PICTURE = 4096; // the largest picture an iPhone can draw

/** What is stored in the note: shapes, the pictures they use and the background. */
function pack(elements, files, background) {
  const shapes = live(elements);
  const used = new Set(shapes.map((el) => el.fileId).filter(Boolean));
  // A copy: Excalidraw goes on changing its own shapes in place.
  return structuredClone({
    elements: shapes,
    files: Object.fromEntries(Object.entries(files || {}).filter(([id]) => used.has(id))),
    background,
  });
}

/** '' for an empty canvas. */
async function toPng({ elements, files, background }, options) {
  if (!elements.length) return '';
  const blob = await exportToBlob({
    elements,
    files,
    appState: { viewBackgroundColor: background, exportBackground: true },
    mimeType: 'image/png',
    exportPadding: 24,
    ...options,
  });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Shows `scene` inside `parent`, once it is ready for drawing. `onChange` runs when the drawing itself changes, not on panning or selecting. */
export async function mountCanvas(parent, { scene, readOnly, onChange }) {
  let current = {
    elements: restoreElements((scene && scene.elements) || [], null),
    files: (scene && scene.files) || {},
    background: (scene && scene.background) || '#ffffff',
  };
  const version = (c) => `${getSceneVersion(c.elements)}:${c.background}`;
  let seen = version(current);
  const initialData = {
    elements: current.elements,
    files: current.files,
    appState: { viewBackgroundColor: current.background },
    scrollToContent: true,
  };
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const host = parent.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const { DefaultItems } = MainMenu;
  const render = () => root.render(h(Excalidraw, {
    initialData,
    excalidrawAPI: ready,
    viewModeEnabled: readOnly,
    theme: dark.matches ? 'dark' : 'light',
    langCode: 'en',
    aiEnabled: false,
    validateEmbeddable: false,
    UIOptions: { canvasActions: { export: false, loadScene: false, saveAsImage: false, saveToActiveFile: false, toggleTheme: false } },
    onChange: (elements, appState, files) => {
      if (appState.isLoading) return;
      current = { elements, files, background: appState.viewBackgroundColor };
      const now = version(current);
      if (now === seen) return;
      seen = now;
      onChange();
    },
  }, h(MainMenu, null,
    h(DefaultItems.ClearCanvas), h(DefaultItems.ChangeCanvasBackground), h(DefaultItems.Help))));
  render();
  dark.addEventListener('change', render);
  await started;
  const scenePack = () => pack(current.elements, current.files, current.background);
  return {
    scene: scenePack,
    /** The words on the canvas, for search and for devices that cannot show it. */
    text: () => getTextFromElements(live(current.elements)),
    png: () => toPng(scenePack(), {
      getDimensions: (width, height) => {
        const scale = Math.min(2, MAX_PICTURE / Math.max(width, height));
        return { width: width * scale, height: height * scale, scale };
      },
    }),
    /** A small picture for the note's card. */
    thumb: () => toPng(scenePack(), { maxWidthOrHeight: 480 }),
    focus: () => host.querySelector('.excalidraw').focus(),
    destroy() {
      dark.removeEventListener('change', render);
      root.unmount();
      host.remove();
    },
  };
}
