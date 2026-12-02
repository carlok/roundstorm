import type React from 'react'
import { useState } from 'react'
import type { ResultCard } from '../types.ts'
import { LEVEL_LABEL } from '../../../server/src/types.ts'
import { Markdown } from './Markdown.tsx'

/**
 * Pinned at the end of the transcript (plan §13). "Two positions remain" and
 * "conclave failed" are first-class outcomes here, styled as results rather
 * than as errors — an unresolved disagreement is a legitimate research finding.
 */
export function ResultCardView({ card, onCopy, onCopyJson, onSynthesise, citeInto }: {
  card: ResultCard
  onCopy: (c: ResultCard) => void
  onCopyJson?: (c: ResultCard) => void
  /** Ask for a real synthesis of a card no synthesiser wrote (after a Stop). */
  onSynthesise?: (c: ResultCard) => Promise<boolean>
  /** In a side room: post this result into the room it was forked from (#101). */
  citeInto?: { name: string; onCite: (c: ResultCard) => Promise<boolean> }
}) {
  const [open, setOpen] = useState(true)
  const [asked, setAsked] = useState(false)
  const [cited, setCited] = useState<'no' | 'citing' | 'yes'>('no')
  const tone = card.level === 'conclave_failed' ? 'warn'
    : card.level === 'strong_consensus' || card.level === 'conclave_reached' ? 'good' : 'neutral'

  return (
    <div className={`resultcard tone-${tone}`}>
      <button className="result-head" onClick={() => setOpen(o => !o)}>
        <span className="result-kicker">Result</span>
        <span className="result-level">{LEVEL_LABEL[card.level] ?? card.level}</span>
        <span className="result-toggle">{open ? '▾' : '▸'}</span>
      </button>

      {open && (
        <div className="result-body">
          {card.failureReason && <p className="result-fail">{card.failureReason}</p>}

          <Section title="Best current conclusion">
            <Markdown>{card.conclusion}</Markdown>
          </Section>
          {card.why && <Section title="Why"><Markdown>{card.why}</Markdown></Section>}

          <List title="Common ground" items={card.commonGround} />
          <List title="Remaining disagreement" items={card.disagreement} />
          <List title="Alternative hypotheses" items={card.alternatives} />
          <List title="Evidence" items={card.evidence} />
          <List title="Unknowns" items={card.unknowns} />
          <List title="Recommended next steps" items={card.nextSteps} />

          {card.narrated === false && onSynthesise && (
            <p className="result-unnarrated">
              Nobody summarised this run, so the card holds only the leading position.{' '}
              <button className="linkish" disabled={asked}
                      onClick={() => { setAsked(true); void onSynthesise(card).then(ok => { if (!ok) setAsked(false) }) }}>
                {asked ? 'Synthesising…' : 'Synthesise what was said'}
              </button>
            </p>
          )}
          <div className="result-actions">
            <button onClick={() => onCopy(card)}>Copy as Markdown</button>
            {onCopyJson && <button onClick={() => onCopyJson(card)}>Copy as JSON</button>}
            {citeInto && (
              <button disabled={cited !== 'no'}
                      title={`Post this result into “${citeInto.name}”, as your message there`}
                      onClick={() => {
                        setCited('citing')
                        void citeInto.onCite(card).then(ok => setCited(ok ? 'yes' : 'no'))
                      }}>
                {cited === 'yes' ? `Cited into “${citeInto.name}”` : cited === 'citing' ? 'Citing…' : `Cite into “${citeInto.name}”`}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="result-section"><h4>{title}</h4>{children}</div>
)

const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <div className="result-section">
      <h4>{title}</h4>
      <ul>{items.map((it, i) => <li key={i}>{it}</li>)}</ul>
    </div>
  ) : null
