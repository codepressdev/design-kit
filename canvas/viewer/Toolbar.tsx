/**
 * The canvas's toolbar, as CodePress's share canvas draws it: the canvas's
 * title, the Pages menu (All pages, then each page; picking one shows it),
 * and the zoom (−, the scale, +, Fit).
 */
import type { ReactNode } from "react";

import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE } from "../src/canvasModel.ts";
import type { PlanCanvasController } from "../src/PlanCanvas.tsx";
import {
  CheckIcon,
  ChevronDownIcon,
  CodeIcon,
  DiagramIcon,
  FileIcon,
  GlobeIcon,
  ImageIcon,
  LayersIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
  TextIcon,
} from "./icons.tsx";
import { sizeLabel, type PageKind, type ViewerPage } from "./model.ts";
import { Popover } from "./popover.tsx";

const KIND_ICON: Record<PageKind, () => ReactNode> = {
  html: FileIcon,
  svg: ImageIcon,
  image: ImageIcon,
  markdown: TextIcon,
  jsx: CodeIcon,
  mermaid: DiagramIcon,
  link: GlobeIcon,
};

export function PagesMenu({
  canvas,
  pages,
}: {
  canvas: PlanCanvasController;
  pages: readonly ViewerPage[];
}) {
  const focused = pages.find((page) => page.key === canvas.focused);
  const label = focused?.title ?? "Pages";
  return (
    <Popover
      label={focused ? `Pages: ${focused.title}` : "Pages"}
      role="menu"
      testId="canvas-pages"
      className="cpv-pages"
      triggerClassName="cpv-action cpv-action--strong"
      panelClassName="cpv-menu"
      trigger={() => (
        <>
          <LayersIcon />
          <span className="cpv-pages-label cpv-wide">{label}</span>
          <span className="cpv-wide">
            <ChevronDownIcon />
          </span>
        </>
      )}
    >
      {(close) => (
        <>
          <button
            type="button"
            role="menuitem"
            className="cpv-menu-item"
            data-testid="canvas-pages-all"
            onClick={() => {
              canvas.fit();
              close();
            }}
          >
            <ScanIcon />
            <span className="cpv-menu-title">All pages</span>
            <span className="cpv-muted">Fit</span>
          </button>
          <div role="separator" className="cpv-separator" />
          {pages.map((page) => {
            const on = page.key === canvas.focused;
            const Icon = KIND_ICON[page.kind];
            const size = sizeLabel(page.viewport);
            return (
              <button
                key={page.key}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                aria-label={size ? `${page.title}, ${size}` : page.title}
                title={`${page.title} (${page.key})`}
                className="cpv-menu-item"
                data-testid="canvas-pages-item"
                data-key={page.key}
                onClick={() => {
                  canvas.focusPage?.(page.key);
                  close();
                }}
              >
                <Icon />
                <span className="cpv-menu-title">{page.title}</span>
                {size ? (
                  <span className="cpv-muted cpv-tabular">{size}</span>
                ) : null}
                <CheckIcon
                  className={on ? "cpv-icon" : "cpv-icon cpv-invisible"}
                />
              </button>
            );
          })}
        </>
      )}
    </Popover>
  );
}

export function ZoomControls({ canvas }: { canvas: PlanCanvasController }) {
  return (
    <>
      <span aria-hidden="true" className="cpv-divider" />
      <div role="group" aria-label="Zoom" className="cpv-zoom">
        <button
          type="button"
          className="cpv-icon-button"
          aria-label="Zoom out"
          title="Zoom out"
          data-testid="canvas-zoom-out"
          disabled={canvas.scale <= CANVAS_MIN_SCALE + 0.001}
          onClick={canvas.zoomOut}
        >
          <MinusIcon />
        </button>
        <span
          className="cpv-zoom-level"
          aria-live="polite"
          data-testid="canvas-zoom-level"
        >
          {Math.round(canvas.scale * 100)}%
        </span>
        <button
          type="button"
          className="cpv-icon-button"
          aria-label="Zoom in"
          title="Zoom in"
          data-testid="canvas-zoom-in"
          disabled={canvas.scale >= CANVAS_MAX_SCALE - 0.001}
          onClick={canvas.zoomIn}
        >
          <PlusIcon />
        </button>
      </div>
      <button
        type="button"
        className="cpv-action"
        aria-pressed={canvas.view.fit}
        title="Fit every page"
        data-testid="canvas-zoom-fit"
        onClick={canvas.fit}
      >
        Fit
      </button>
    </>
  );
}

export function CanvasToolbar({
  title,
  canvas,
  pages,
}: {
  title: string;
  canvas: PlanCanvasController;
  pages: readonly ViewerPage[];
}) {
  return (
    <div className="cpv-toolbar" data-testid="canvas-toolbar">
      <h1 className="cpv-title" data-testid="canvas-title">
        {title}
      </h1>
      <span className="cpv-spacer" />
      <PagesMenu canvas={canvas} pages={pages} />
      <ZoomControls canvas={canvas} />
    </div>
  );
}
