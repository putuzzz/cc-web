import { memo, useEffect, useRef, useState, type PointerEvent } from 'react'
import { useAuiState } from '@assistant-ui/react'
import { useMedia } from './ui'

// The landscape is drawn on an integer grid so it stays sharp at any zoom.
const pines = [
  [30, 47, 0.56],
  [34, 46, 0.8],
  [40, 46, 0.6],
  [44, 47, 1.2],
  [50, 47, 0.64],
  [54, 46, 0.82],
  [61, 47, 0.45],
  [68, 47, 0.6],
  [72, 46, 0.4],
  [195, 47, 0.44],
  [201, 46, 0.55],
  [206, 47, 0.39],
  [209, 46, 0.87],
  [215, 46, 0.62],
  [221, 46, 1.23],
  [226, 46, 0.79],
  [231, 46, 0.98],
  [238, 47, 0.6],
]
const sparkle = 'M0 -3h1v2h1v1h2v1h-2v1h-1v2h-1v-2h-1v-1h-2v-1h2v-1h1Z'

function NightSky() {
  return (
    <g className="night-sky">
      <defs>
        <radialGradient id="twilight">
          <stop stopColor="#55536d" />
          <stop offset=".48" stopColor="#3c435c" />
          <stop offset="1" stopColor="#303549" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="moonlight">
          <stop stopColor="#ffc980" stopOpacity=".28" />
          <stop offset="1" stopColor="#ffd19b" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse fill="url(#twilight)" cx="132" cy="26" rx="132" ry="26" />
      <circle fill="url(#moonlight)" cx="182" cy="14" r="14" />
      <path
        fill="#ffdda2"
        d="M179 5h3v1h-2v2h-1v4h1v2h1v1h2v1h2v1h4v-1h2v1h-1v2h-2v1h-2v1h-7v-1h-2v-1h-1v-1h-1v-2h-1v-2h-1v-3h1V9h1V8h1V7h1V6h2z"
      />
      <path fill="#fff0c6" d="M179 5h3v1h-2v2h-1v4h1v2h1v1h-2v-2h-1V9h1V7h-2V6h2Z" />
      <g className="sky-stars" fill="#d5d9ed">
        <path d="M47 12h1v1h-1zM75 7h1v1h-1zM92 16h1v1h-1zM123 10h1v1h-1zM143 6h1v1h-1zM166 19h1v1h-1zM200 11h1v1h-1zM223 15h1v1h-1z" />
        <path
          opacity=".55"
          d="M32 22h1v1h-1zM55 20h1v1h-1zM82 14h1v1h-1zM101 8h1v1h-1zM118 17h1v1h-1zM138 14h1v1h-1zM169 8h1v1h-1zM194 6h1v1h-1zM205 16h1v1h-1zM231 8h1v1h-1z"
        />
        <path d={sparkle} transform="translate(65 13) scale(.65)" />
        <path d={sparkle} transform="translate(211 9) scale(.55)" />
      </g>
      <g className="sky-meteor" fill="#ffedc3" opacity="0">
        <path d="M108 6h2v2h-2zM110 5h2v1h-2z" />
        <path opacity=".6" d="M112 4h2v1h-2zM114 3h2v1h-2z" />
        <path opacity=".26" d="M116 2h2v1h-2zM118 1h2v1h-2zM120 0h2v1h-2z" />
      </g>
      <g className="sky-clouds" fill="#7a7892" opacity=".48">
        <path
          id="night-clouds"
          d="M25 24h12v1H25zM50 22h10v-1h6v-1h7v1h3v1h6v1H50zM71 25h10v1H71zM90 20h9v1h-9zM183 20h10v-1h4v-1h7v1h4v1h6v1h-31zM222 22h10v1h-10z"
        />
        <use href="#night-clouds" x="-264" />
      </g>
    </g>
  )
}

const Scenery = memo(function Scenery() {
  return (
    <>
      <defs>
        <linearGradient id="fade">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".19" stopColor="white" />
          <stop offset=".81" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="mist">
          <path fill="url(#fade)" d="M0 0h264v58H0z" />
        </mask>
        <linearGradient id="moonlit-path">
          <stop stopColor="#43575a" />
          <stop offset=".36" stopColor="#61636a" />
          <stop offset=".5" stopColor="#927465" />
          <stop offset=".64" stopColor="#61636a" />
          <stop offset="1" stopColor="#43575a" />
        </linearGradient>
        <g id="pine">
          <path
            fill="currentColor"
            d="M-1 -23h2v4h1v3h1v2h-1v2h1v2h1v2h-1v2h1v1h1v3h-4v3h-2v-3h-4v-2h1v-2h1v-2h-1v-1h1v-3h1v-2h-1v-1h1v-3h1z"
          />
          <path
            fill="var(--pine-shadow, #516756)"
            opacity=".35"
            d="M0 -18h1v4h1v2h1v2h1v2h-1v2h1v1h1v3h-4v3h-1v-5h-1v-2h1v-3h-1v-1h1z"
          />
          <path
            fill="var(--pine-light, #f7e3aa)"
            opacity=".55"
            d="M-1 -20h1v4h-1v2h-2v-1h1v-3h1zM-2 -12h1v2h-1v2h-2v-1h1v-2h1zM-3 -6h1v2h-2v1h-1v-1h1v-2z"
          />
        </g>
        <path id="cloud" d="M0 0h4v-2h3v-2h3v-3h3v-1h6v2h2v3h4v1h3v2Z" />
        <g id="flower">
          <path fill="var(--stem, #89946b)" d="M0 0v-4h1v2h2v1h-2v1Z" />
          <path fill="currentColor" d="M-1 -5h1v-1h1v1h1v2h-3Z" />
        </g>
      </defs>
      <g mask="url(#mist)">
        <NightSky />
        <g className="day-sky">
          <path
            fill="#ffd299"
            d="M177 8h7v1h2v1h2v2h1v2h1v7h-1v2h-1v2h-2v1h-2v1h-7v-1h-2v-1h-2v-2h-1v-2h-1v-7h1v-2h1v-2h2v-1h2Z"
          />
          <g className="sky-clouds" fill="#f9e4cd">
            <g id="high-clouds">
              <use href="#cloud" x="45" y="17" />
              <use href="#cloud" x="186" y="16" />
              <path d="M31 18h11v1H31zM74 16h5v1h-5zM65 12h9v1h-9zM180 16h10v1h-10zM218 18h6v1h-6z" />
            </g>
            <use href="#high-clouds" x="-264" />
          </g>
          <g className="sky-clouds sky-low-clouds" fill="#f9e4cd">
            <g id="low-clouds">
              <use href="#cloud" x="83" y="26" />
              <use href="#cloud" transform="translate(13 23) scale(.65)" />
              <use href="#cloud" transform="translate(152 25) scale(.7)" />
              <path d="M171 20h24v1h-24zM75 25h6v1h-6z" />
            </g>
            <use href="#low-clouds" x="-264" />
          </g>
          <g className="sky-birds" fill="#a19a83">
            <path d="M91 14h2v1h1v1h1v-1h1v-1h2v1h-2v1h-1v1h-1v-1h-1v-1h-2z" />
            <path d="M101 10h2v1h1v-1h2v1h-2v1h-1v-1h-2z" />
          </g>
        </g>
        <path
          fill="var(--ridge-back, #f9eadc)"
          d="M0 34h9v-4h12v2h10v2h11v-3h7v-3h4v-2h7v2h3v2h8v-2h6v-3h3v-2h4v-2h5v2h3v1h3v2h3v2h4v2h4v2h5v2h11v-1h14v1h9v-2h9v-3h6v-2h5v2h4v-3h4v-2h3v-2h5v2h4v3h4v2h4v1h7v-3h5v-2h6v-3h5v1h8v3h7v2h8v3h7v1h18v16H0Z"
        />
        <path
          fill="var(--ridge-front, #eedbc2)"
          d="M0 35h19v-2h12v-2h6v-3h4v-2h5v-2h6v2h3v2h3v2h4v2h5v-1h6v-2h4v-3h3v-2h5v2h3v2h4v2h4v2h4v2h6v2h6v2h17v4h18v-3h7v-2h9v-2h5v-2h6v-2h4v-1h6v2h5v-3h4v-2h4v-2h4v-2h3v-2h4v2h3v2h3v1h3v2h3v2h4v2h7v2h12v2h20v12H0Z"
        />
        <path
          fill="var(--foothills, #d9d8b9)"
          d="M0 34h12v-2h8v-2h10v2h6v2h9v2h25v-2h6v-2h4v-1h5v2h3v2h5v2h7v2h9v2h48v-2h4v-2h9v-2h4v-1h6v2h7v-3h5v-2h5v-2h6v2h3v2h6v1h8v-1h7v-2h5v-3h6v-2h5v2h6v4h15v16H0Z"
        />
        <path
          fill="var(--forest, #c1c9ac)"
          d="M0 41h14v-4h10v-4h6v-2h7v2h4v1h8v2h8v-1h8v1h5v1h7v2h9v1h7v2h9v1h61v-2h10v-2h7v-1h8v-2h8v-2h6v-1h6v2h6v1h9v-2h6v-1h8v-1h8v3h10v2h9v11H0Z"
        />
        {Array.from({ length: 58 }, (_, i) => (
          <use
            key={i}
            href="#pine"
            color={i % 3 === 1 ? 'var(--fir-near, #a0af93)' : 'var(--fir-far, #b0bb9b)'}
            transform={`translate(${i < 29 ? i * 3 + 6 : 258 - (i - 29) * 3} ${45 - (i % 4)}) scale(${0.13 + ((i * 7) % 8) * 0.036})`}
          />
        ))}
        <path
          fill="var(--clearing, #a7b691)"
          d="M0 40h16v-2h10v1h12v-1h10v1h10v1h11v1h10v1h7v1h8v1h12v1h50v-1h12v-2h11v-1h11v-1h5v-2h12v2h16v-2h13v1h28v10H0Z"
        />
        {pines.map(([x, y, s]) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
            <use
              href="#pine"
              className={s >= 0.78 ? 'pine-crown' : undefined}
              style={{ animationDelay: (x % 100) / 16 - 8 + 's' }}
              color={
                s > 0.9
                  ? 'var(--pine-near, #788e76)'
                  : s > 0.65
                    ? 'var(--pine-mid, #879f80)'
                    : 'var(--pine-far, #96a987)'
              }
            />
          </g>
        ))}
        <path
          fill="var(--grass, #a8b682)"
          d="M0 45h14v-2h5v-1h3v-2h5v1h6v2h9v-1h6v2h7v-1h5v-1h4v2h8v1h6v-1h6v1h13v1h7v-2h7v2h47v-2h6v1h10v-2h6v-1h4v2h5v1h6v-1h9v1h11v-2h7v1h5v-2h5v1h5v-2h6v1h9v2h22v5H0Z"
        />
        <path
          fill="var(--grass-light, #d6d69c)"
          d="M0 47h19v-1h9v1h16v-1h8v1h15v-1h7v1h11v-1h7v-1h7v-1h5v1h4v-1h7v1h9v-1h15v1h10v-1h4v-1h8v2h8v1h8v1h6v-1h6v-1h10v2h6v-1h14v1h11v-1h9v-1h15v1h10v3h-58v1H57v-1H0Z"
        />
        <path
          fill="var(--path, #ebe2b5)"
          d="M50 49h16v-1h14v1h12v-1h16v-1h7v-1h7v-1h18v1h12v1h6v1h21v1h17v-1h8v1h12v1h-20v1h-20v-1h-11v1h-11v2h-14v1h-21v-1h-13v-1H94v-1H73v-1H50Z"
        />
        <path
          className="ground-shadow"
          fill="var(--path-shadow, #d6b893)"
          d="M111 48h8v-1h25v1h9v1h-7v1h-28v-1h-7Z"
        />
        <g fill="var(--path-edge, #e9ddbd)">
          <path d="M66 52h12v1H66zM85 53h6v1h-6zM100 54h9v1h-9zM167 52h8v1h-8zM181 54h5v1h-5zM193 52h11v1h-11zM54 50h6v1h-6z" />
        </g>
        {[23, 34, 46, 59, 62, 79, 83, 97, 104, 108, 154, 158, 163, 180, 185, 202, 209, 218, 230, 243].map(
          (x, i) => (
            <g key={x} transform={`translate(${x} ${48 - (i % 3)}) scale(${0.53 + ((i * 3) % 5) * 0.15})`}>
              <use
                href="#flower"
                className={i % 5 ? 'meadow-flower' : undefined}
                style={{ animationDelay: (x % 100) / 16 - 8 + 's' }}
                color={
                  [
                    'var(--poppy, #e5814e)',
                    'var(--gold, #f8b855)',
                    'var(--daisy, #fffced)',
                    'var(--peach, #e8985f)',
                  ][i % 4]
                }
              />
            </g>
          ),
        )}
      </g>
      <g className="sparkles" fill="#ec9951">
        <path d={sparkle} transform="translate(111 24) scale(.85)" />
        <path d={sparkle} transform="translate(152 15)" />
        <path d={sparkle} transform="translate(159 10) scale(.54)" />
        <path d={sparkle} transform="translate(113 11) scale(.48)" />
      </g>
      <g className="fireflies" fill="#ffe295">
        {[
          [49, 37],
          [77, 42],
          [98, 36],
          [167, 42],
          [189, 37],
          [215, 40],
        ].map(([x, y], i) => (
          <g key={x} transform={`translate(${x} ${y})`}>
            <g className="firefly" style={{ animationDelay: -1.7 * i + 's' }}>
              <rect x="-1" y="-1" width="3" height="3" opacity=".14" />
              <rect width="1" height="1" />
            </g>
          </g>
        ))}
      </g>
    </>
  )
})

const tricks = ['wave', 'heart', 'leap'] as const
type Trick = (typeof tricks)[number]

export const Landscape = memo(function Landscape() {
  const quiet = useAuiState((s) => !!(s.composer.text || s.composer.attachments.length || s.composer.quote))
  const reduced = useMedia('(prefers-reduced-motion: reduce)')
  const [paused, setPaused] = useState(document.hidden)
  const [action, play] = useState<Trick | 'hello' | null>(quiet || reduced ? null : 'hello')
  const previous = useRef<Trick | null>(null)
  const gaze = useRef<SVGGElement>(null)

  useEffect(() => {
    const sync = () => setPaused(document.hidden)
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])

  useEffect(() => {
    if (reduced) play(null)
    if (quiet || reduced || paused) gaze.current?.style.removeProperty('--look')
  }, [quiet, reduced, paused])

  function look(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch' || quiet || paused || reduced || !gaze.current) return
    const box = event.currentTarget.getBoundingClientRect()
    // Quantize in SVG pixels and update only the eyes, without rendering the scene again.
    const dx = (event.clientX - box.left) / box.width - 0.5
    const dy = (event.clientY - box.top) / box.height - 0.52
    const x = Math.round(Math.max(-2, Math.min(2, dx * 10)))
    const y = Math.round(Math.max(-1, Math.min(1, dy * 4)))
    gaze.current.style.setProperty('--look', `translate(${x}px, ${y}px)`)
  }

  function greet() {
    if (action && action !== 'hello') return
    const choices = tricks.filter((trick) => trick !== previous.current)
    previous.current = choices[Math.floor(Math.random() * choices.length)]
    play(previous.current)
  }

  return (
    <div
      className="landscape-scene"
      onPointerMove={look}
      onPointerLeave={() => gaze.current?.style.removeProperty('--look')}
    >
      <svg
        className="landscape"
        viewBox="0 0 264 58"
        shapeRendering="crispEdges"
        aria-hidden="true"
        data-quiet={quiet || undefined}
        data-paused={paused || undefined}
        data-hello={action === 'hello' || undefined}
        data-trick={action === 'hello' ? undefined : action}
      >
        <Scenery />
        <g
          className="clawd"
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget) play(null)
          }}
        >
          <path fill="#c45e3e" d="M119 39h26v4h-1v5h-3v-5h-3v5h-3v-5h-6v5h-3v-5h-3v5h-3v-5h-1Z" />
          <g className="clawd-body">
            <path fill="#de7955" d="M117 20h30v22h-30zM113 32h4v6h-4z" />
            <path fill="#ed946f" d="M117 20h30v1h-29v11h-1Z" />
            <path fill="#ce6847" d="M113 37h4v1h-4zM117 41h30v1h-30z" />
            <g className="clawd-arm">
              <path fill="#de7955" d="M146 32h5v6h-5z" />
              <path fill="#ce6847" d="M147 37h4v1h-4z" />
            </g>
            <g className="clawd-gaze" ref={gaze} fill="#39281f">
              {action === 'heart' ? (
                <path d="M122 31v-3h1v-1h3v1h1v3h-1.5v-2.5h-2V31zM138 31v-3h1v-1h3v1h1v3h-1.5v-2.5h-2V31z" />
              ) : (
                <path className="eyes" d="M123 27h2.5v6H123zM139 27h2.5v6H139z" />
              )}
            </g>
          </g>
        </g>
        {action === 'heart' && (
          <g className="pixel-heart">
            <path
              fill="#e66b56"
              d="M127 10h1V9h3v1h2V9h3v1h1v3h-1v1h-1v1h-1v1h-1v1h-2v-1h-1v-1h-1v-1h-1v-1h-1Z"
            />
            <path fill="#ffcfab" d="M128 11h1v-1h1v1h-1v1h-1z" />
          </g>
        )}
        {action === 'wave' && (
          <path
            className="wave-lines"
            fill="#e79557"
            d="M152 24h1v3h-1zM155 27h1v-1h1v1h-1v1h-1zM156 30h3v1h-3z"
          />
        )}
        {action === 'leap' && (
          <g className="jump-stars" fill="#f7b05c">
            <path d={sparkle} transform="translate(108 40) scale(.7)" />
            <path d={sparkle} transform="translate(158 39) scale(.9)" />
            <path d="M102 34h2v2h-2zM164 36h2v2h-2zM112 33h1v1h-1zM156 31h2v2h-2z" />
          </g>
        )}
      </svg>
      {!reduced && (
        <button
          type="button"
          className="landscape-play"
          aria-label="和像素小伙伴打招呼"
          onPointerDown={(event) => event.preventDefault()}
          onClick={greet}
        />
      )}
    </div>
  )
})
