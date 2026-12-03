"use client";

import { Play } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FONT_WEIGHT_NAMES } from "../font/fontWeights";
import { films, formatDay, dayOf, type Chapter } from "./data";
import styles from "./evolution.module.css";

/// Lays a page out at `width` CSS pixels and scales it down to fit its box, so a
/// desktop site or a 600px email reads as itself inside a smaller card.
export function ScaledFrame({ width, children, label }: { width: number; children: ReactNode; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 0, height: 0 });

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => {
      const scale = element.clientWidth / width;
      setSize({ scale, height: element.clientHeight / scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div ref={box} className={styles.scaled} role="group" aria-label={label}>
      {size.scale > 0 && (
        <div style={{ width, height: size.height, transform: `scale(${size.scale})` }}>{children}</div>
      )}
    </div>
  );
}

export function Compare({ before, after }: { before: string; after: string }) {
  const [reveal, setReveal] = useState(50);
  return (
    <div className={styles.compare} style={{ "--reveal": `${reveal}%` } as React.CSSProperties}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={after} alt="The homepage on 3 December: Your agents. One place to build." />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={before} alt="The homepage on 13 November: Run every agent harness in one app." className={styles.before} />
      <span className={styles.compareTag} data-side="before">13 Nov</span>
      <span className={styles.compareTag} data-side="after">3 Dec</span>
      <span className={styles.compareLine} aria-hidden />
      <input type="range" min={0} max={100} value={reveal} onChange={(event) => setReveal(Number(event.target.value))}
        aria-label="Show more of the 13 November homepage" />
    </div>
  );
}

export function ChapterSlide({ chapter }: { chapter: Chapter }) {
  return (
    <div className={styles.split}>
      <div className={styles.copy}>
        <p className={styles.eyebrow}>{chapter.eyebrow}</p>
        <h2>{chapter.title}</h2>
        <p className={styles.lede}>{chapter.lede}</p>
        <Timeline items={chapter.items} />
      </div>
      <figure className={styles.art}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={chapter.art.src} alt={chapter.art.alt} loading="lazy" />
      </figure>
    </div>
  );
}

export function Timeline({ items }: { items: { date: string; text: string }[] }) {
  return (
    <ol className={styles.shipped}>
      {items.map(({ date, text }) => (
        <li key={date + text}>
          <time dateTime={date}>{formatDay(dayOf(date))}</time>
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}

/// Carbon Sans at one weight, picked on a slider across its whole axis. The
/// site loads the variable file with a 100–900 range, so any step renders.
export function FontSpecimen({ stats }: { stats: { name: string; value: string }[] }) {
  const [weight, setWeight] = useState(400);
  const named = FONT_WEIGHT_NAMES[Math.round(weight / 100) * 100 as keyof typeof FONT_WEIGHT_NAMES];
  return (
    <div className={styles.specimen} style={{ "--weight": weight } as React.CSSProperties}>
      <p className={styles.specimenGlyphs} aria-hidden>Aa</p>
      <p className={styles.specimenLine}>Your agents. One place to build.</p>
      <label className={styles.weight}>
        <span>{named} · {weight}</span>
        <input type="range" min={100} max={900} step={10} value={weight}
          onChange={(event) => setWeight(Number(event.target.value))} aria-label="Carbon Sans weight" />
      </label>
      <dl>
        {stats.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
    </div>
  );
}

const series = [...new Set(films.map((film) => film.series))];

/// One player and a list beside it. Only the chosen film loads; the rest are posters.
export function FilmGallery({ active }: { active: boolean }) {
  const [selected, setSelected] = useState(0);
  const [autoplay, setAutoplay] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const film = films[selected];

  useEffect(() => {
    if (!active) player.current?.pause();
  }, [active]);

  return (
    <div className={styles.films}>
      <figure className={styles.player}>
        <video ref={player} key={film.slug} src={`/evolution/films/${film.slug}.mp4`}
          poster={`/evolution/films/${film.slug}.jpg`} controls playsInline preload="none" autoPlay={autoplay} />
        <figcaption aria-live="polite">
          <strong>{film.title}</strong>
          <span>{film.series} · {film.length} · {formatDay(dayOf(film.date))}</span>
        </figcaption>
      </figure>
      <div className={styles.reel}>
        {series.map((name) => (
          <section key={name} aria-label={name}>
            <h3>{name}</h3>
            <ul>
              {films.map((item, index) => item.series === name && (
                <li key={item.slug}>
                  <button type="button" aria-pressed={selected === index}
                    onClick={() => { setAutoplay(true); setSelected(index); }}>
                    <span className={styles.thumb}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/evolution/films/${item.slug}.jpg`} alt="" loading="lazy" />
                      <Play aria-hidden="true" />
                    </span>
                    <span className={styles.reelText}>
                      <strong>{item.title}</strong>
                      <span>{item.length}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
