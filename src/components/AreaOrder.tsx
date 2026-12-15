import { useRef, useState, type CSSProperties } from 'react';
import { areaColor, movePlanArea } from '../lib/editorPlanAreas';
import type { EditorPlanArea } from '../types';

export type TranslateEditor = (english: string, swedish: string) => string;

export function AreaOrder({ areas, onChange, t }: {
  areas: EditorPlanArea[];
  onChange: (areas: EditorPlanArea[]) => void;
  t: TranslateEditor;
}) {
  const [target, setTarget] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const drag = useRef<{ id: string; pointer: number } | null>(null);
  const itemAt = (x: number, y: number) => {
    const row = document.elementsFromPoint(x, y).find((element) =>
      element instanceof HTMLElement && element.dataset.areaOrder !== undefined && list.current?.contains(element),
    ) as HTMLElement | undefined;
    return row ? Number(row.dataset.areaOrder) : null;
  };
  const move = (id: string, index: number) => {
    const next = movePlanArea(areas, id, index);
    if (next !== areas) onChange(next);
  };
  const endDrag = () => {
    drag.current = null;
    setTarget(null);
  };
  return (
    <section className="ui-section">
      <h2 className="ui-section-header">{t('Area order', 'Områdesordning')}</h2>
      <p className="ui-footnote">{areas.length
        ? t('Drag or use the arrows to change the driving order. Area numbers stay the same.',
          'Dra eller använd pilarna för att ändra körordningen. Områdesnumren ändras inte.')
        : t('Draw around a neighborhood with the Area tool.', 'Rita runt ett kvarter med verktyget Område.')}</p>
      {areas.length > 0 && (
        <>
          <ol className="ui-area-list" ref={list}
            onPointerMove={(e) => {
              if (drag.current?.pointer === e.pointerId) setTarget(itemAt(e.clientX, e.clientY));
            }}
            onPointerUp={(e) => {
              if (drag.current?.pointer !== e.pointerId) return;
              const destination = itemAt(e.clientX, e.clientY);
              if (destination !== null) move(drag.current.id, destination);
              endDrag();
            }}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}>
            {areas.map((area, index) => {
              const number = area.number ?? index + 1;
              const label = t(`Area ${number}`, `Område ${number}`);
              return (
                <li key={area.id} data-area-order={index}
                  className={`ui-area-block${target === index ? ' is-drop-target' : ''}`}
                  style={{ '--area-color': areaColor(number) } as CSSProperties}>
                  <div className="ui-area-block-title">
                    <button type="button" className="ui-area-handle"
                      aria-label={t(`Drag ${label}`, `Dra ${label}`)}
                      onPointerDown={(e) => {
                        if (!e.isPrimary || e.button !== 0) return;
                        drag.current = { id: area.id, pointer: e.pointerId };
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setTarget(index);
                      }}
                    >⠿</button>
                    <span className="ui-area-block-badge">{number}</span>
                    <span>{label}</span>
                    <span className="ui-row-value">{t(`Stop ${index + 1}`, `Stopp ${index + 1}`)}</span>
                  </div>
                  <div className="ui-area-actions">
                    <button type="button" disabled={index === 0} onClick={() => move(area.id, index - 1)}
                      aria-label={t(`Move ${label} earlier`, `Flytta ${label} tidigare`)}>↑</button>
                    <button type="button" disabled={index === areas.length - 1} onClick={() => move(area.id, index + 1)}
                      aria-label={t(`Move ${label} later`, `Flytta ${label} senare`)}>↓</button>
                    <button type="button" onClick={() => onChange(areas.filter((x) => x.id !== area.id))}
                      aria-label={t(`Remove ${label}`, `Ta bort ${label}`)}>×</button>
                  </div>
                </li>
              );
            })}
          </ol>
          <button type="button" className="ui-button ui-button-plain" onClick={() => onChange([])}>
            {t('Clear all areas', 'Rensa alla områden')}
          </button>
        </>
      )}
    </section>
  );
}
