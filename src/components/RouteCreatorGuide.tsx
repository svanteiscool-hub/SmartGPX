import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { TranslateEditor } from './AreaOrder';
import penIcon from '../assets/editor-pen.png';
import areaIcon from '../assets/editor-area.png';
import eraserIcon from '../assets/editor-eraser.png';
import selectIcon from '../assets/editor-select.png';

type GuideStep = { x: number; y: number; title: string; text: string; tool?: string; icon?: string };

function manualSteps(t: TranslateEditor): GuideStep[] {
  return [
    { x: 48, y: 82, title: t('Tap your start', 'Tryck där du vill börja'),
      text: t('Tap a street. The green dot marks your start.', 'Tryck på en gata. Den gröna punkten visar starten.') },
    { x: 182, y: 82, title: t('Tap farther ahead', 'Tryck längre fram'),
      text: t('One tap connects the whole stretch. The arrow shows the end and direction.',
        'Ett tryck ansluter hela sträckan. Pilen visar ruttslutet och färdriktningen.') },
    { x: 269, y: 126, icon: penIcon, tool: t('Pen', 'Penna'), title: t('Choose Pen for a missing road', 'Välj Penna om en väg saknas'),
      text: t('Draw from an existing street so the new road connects.', 'Börja på en befintlig gata för att ansluta den nya vägen.') },
    { x: 271, y: 37, title: t('Draw the missing road', 'Rita vägen som saknas'),
      text: t('Release the pen to add the purple road. Route points turns back on automatically.',
        'Släpp pennan för att lägga till den lila vägen. Ruttpunkter aktiveras igen automatiskt.') },
    { x: 271, y: 37, title: t('Use the new road', 'Använd den nya vägen'),
      text: t('Tap on the new road to connect it to your route.', 'Tryck på den nya vägen för att ansluta den till rutten.') },
    { x: 182, y: 82, title: t('Drive a stretch again', 'Kör samma sträcka igen'),
      text: t('Tap back to repeat a stretch. Only the repeated part turns yellow.', 'Tryck tillbaka för att köra igen. Bara den upprepade sträckan blir gul.') },
    { x: 268, y: 126, tool: t('Preview', 'Förhandsvisa'), title: t('Preview and save', 'Förhandsvisa och spara'),
      text: t('Preview the route, then save it or download a GPX.', 'Förhandsvisa rutten och spara den eller ladda ner en GPX-fil.') },
  ];
}

function automaticSteps(t: TranslateEditor): GuideStep[] {
  return [
    { x: 94, y: 82, tool: t('Select', 'Välj'), icon: selectIcon, title: t('Select the streets to serve', 'Välj gatorna där du ska hämta'),
      text: t('Tap a segment, or double-click to select the whole street.', 'Tryck på en delsträcka eller dubbelklicka för att välja hela gatan.') },
    { x: 172, y: 31, tool: t('Area', 'Område'), icon: areaIcon, title: t('Draw service areas', 'Rita hämtningsområden'),
      text: t('Draw around a neighborhood. Drag the area cards to change the driving order.',
        'Rita runt ett kvarter. Dra områdeskorten för att ändra körordningen.') },
    { x: 182, y: 82, title: t('Choose the main road', 'Välj huvudvägen'),
      text: t('Let the planner choose. Or press Manual under Main road and tap the segments to mark pink.',
        'Låt planeraren välja. Eller tryck på Manuell under Huvudväg och markera delsträckorna rosa.') },
    { x: 271, y: 37, tool: t('Pen', 'Penna'), icon: penIcon, title: t('Add a missing road', 'Lägg till en väg som saknas'),
      text: t('Draw a road with the Pen. Connect at least one end to an existing street.',
        'Rita en väg med Pennan. Anslut minst ena änden till en befintlig gata.') },
    { x: 113, y: 44, tool: t('Eraser', 'Sudd'), icon: eraserIcon, title: t('Exclude an unwanted stretch', 'Hoppa över en delsträcka'),
      text: t('Drag the Eraser over the part you don’t want to serve.', 'Dra Suddet över den delsträcka där du inte vill hämta.') },
    { x: 268, y: 126, tool: t('Build route', 'Bygg rutt'), title: t('Build the route', 'Bygg rutten'),
      text: t('Choose your truck type, then build. Preview the route before saving.', 'Välj fordonstyp och bygg rutten. Förhandsvisa den innan du sparar.') },
  ];
}

function GuideMap({ mode, step }: { mode: 'auto' | 'manual'; step: number }) {
  const manual = mode === 'manual';
  return (
    <svg viewBox="0 0 320 148">
      <path d="M22 82H220V17M112 32V109M162 45V109M271 37H309" fill="none" stroke="#71819c" strokeWidth="7" strokeLinecap="round" />
      {manual ? <>
        {step >= 1 && <path d="M48 82H182" stroke="#22d3ee" strokeWidth="7" strokeLinecap="round" />}
        {step >= 3 && <path d="M220 82Q253 82 271 37" fill="none" stroke="#c084fc" strokeWidth="7" strokeLinecap="round" />}
        {step >= 4 && <path d="M182 82H220Q253 82 271 37" fill="none" stroke={step >= 5 ? '#f5c518' : '#22d3ee'} strokeWidth="7" strokeLinecap="round" />}
        <circle cx="48" cy="82" r="6" fill="#4ade80" stroke="#142033" strokeWidth="2" />
        {step >= 1 && <path d="M-5 5L0 -8L5 5L0 2Z" fill="#fff" stroke="#142033" strokeWidth="1.5"
          transform={step >= 5 ? 'translate(182 82) rotate(-90)' : step === 4 ? 'translate(271 37) rotate(25)' : 'translate(182 82) rotate(90)'} />}
      </> : <>
        {step >= 1 && <rect x="34" y="24" width="157" height="96" rx="12" fill="#38bdf822" stroke="#38bdf8" strokeWidth="2" strokeDasharray="5 4" />}
        <path d={step >= 4 ? 'M112 65V109M162 45V109' : 'M112 32V109M162 45V109'} stroke={step >= 5 ? '#f5c518' : '#3b82f6'}
          strokeWidth="7" strokeLinecap="round" />
        <path d="M48 82H220" stroke={step >= 2 ? '#ff4db8' : '#3b82f6'} strokeWidth="7" strokeLinecap="round" />
        {step >= 3 && <path d="M220 82Q253 82 271 37" fill="none" stroke={step >= 5 ? '#22c55e' : '#c084fc'} strokeWidth="7" strokeLinecap="round" />}
      </>}
    </svg>
  );
}

export function RouteCreatorGuide({ mode, t, onClose }: {
  mode: 'auto' | 'manual';
  t: TranslateEditor;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(0);
  const [shownStep, setShownStep] = useState(0);
  const [reducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [playing, setPlaying] = useState(!reducedMotion);
  const steps = mode === 'manual' ? manualSteps(t) : automaticSteps(t);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => setShownStep(step), reducedMotion ? 0 : 560);
    return () => window.clearTimeout(timer);
  }, [step, reducedMotion]);
  useEffect(() => {
    if (!playing || step === steps.length - 1) return;
    const timer = window.setTimeout(() => setStep(step + 1), 3900);
    return () => window.clearTimeout(timer);
  }, [playing, step, steps.length]);

  const active = steps[step];
  return (
    <dialog ref={dialog} className="ui-manual-guide" onClose={onClose} aria-labelledby="route-guide-title">
      <header>
        <h2 id="route-guide-title">{mode === 'manual' ? t('Manual route demo', 'Demo: manuell rutt') : t('Automatic route demo', 'Demo: automatisk rutt')}</h2>
        <button type="button" className="ui-button ui-button-plain" onClick={() => dialog.current?.close()}>{t('Close', 'Stäng')}</button>
      </header>
      <div className="ui-guide-example" aria-hidden="true">
        <GuideMap mode={mode} step={shownStep} />
        {active.tool && <span className={`ui-guide-preview${shownStep === step ? ' active' : ''}`}>
          {active.icon && <img src={active.icon} alt="" />}{active.tool}
        </span>}
        <span className="ui-guide-cursor" style={{ '--demo-x': `${active.x / 3.2}%`, '--demo-y': `${active.y / 1.48}%` } as CSSProperties}>
          <svg key={step} viewBox="0 0 24 24"><path d="M3 2L4 20L9 15L12 22L15 21L12 14L19 14Z" fill="#fff" stroke="#101828" strokeWidth="2" /></svg>
        </span>
      </div>
      <div className="ui-guide-caption" aria-live="polite">
        <strong>{step + 1}. {active.title}</strong>
        <p>{active.text}</p>
      </div>
      <footer>
        <button type="button" className="ui-button ui-button-tinted" disabled={step === 0}
          onClick={() => { setPlaying(false); setStep(step - 1); }}>{t('Back', 'Tillbaka')}</button>
        <button type="button" className="ui-button ui-button-tinted" onClick={() => {
          if (step === steps.length - 1) { setStep(0); setPlaying(true); }
          else setPlaying(!playing);
        }}>{step === steps.length - 1 ? t('Replay', 'Spela igen') : playing ? t('Pause', 'Pausa') : t('Play', 'Spela')}</button>
        <button type="button" className="ui-button ui-button-tinted" disabled={step === steps.length - 1}
          onClick={() => { setPlaying(false); setStep(step + 1); }}>{t('Next', 'Nästa')}</button>
      </footer>
    </dialog>
  );
}
