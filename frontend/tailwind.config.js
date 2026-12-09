/**
 * Design tokens — "The Instrument". See docs/DESIGN.md for the reasoning.
 *
 * The legacy palette names the pages were written with (slate, indigo, emerald, red, amber, violet, sky…)
 * are re-pointed at the new semantic scales, so every screen speaks the same visual language:
 *
 *   ink    warm neutral — surfaces and text (replaces slate/gray)
 *   volt   the one signal colour — evidence, mastery, the next action (replaces indigo/emerald/green)
 *   ember  gaps, risk, errors (replaces red/rose/orange/pink)
 *   gold   caution, claims not yet proven (replaces amber/yellow)
 *   mist   neutral information, unknowns (replaces violet/sky/blue/cyan/purple)
 *   paper  the reading surface for documents (report, guides)
 */

const ink = {
  50: '#F7F5F0', 100: '#EFECE4', 200: '#E2DFD6', 300: '#CBC8BE', 400: '#A3A097', 500: '#8A877E',
  600: '#57554F', 700: '#3A3935', 800: '#262522', 900: '#181816', 950: '#0F0F0D',
};
const volt = {
  50: '#F6F8EA', 100: '#ECF1CF', 200: '#DDE6A8', 300: '#CEDA83', 400: '#BFCE63', 500: '#A6B64C',
  600: '#8A9A3B', 700: '#6B782E', 800: '#4D5723', 900: '#333A18', 950: '#1B1F0D',
};
const ember = {
  50: '#FFF1EC', 100: '#FFDDD1', 200: '#FFBBA3', 300: '#EE9C7F', 400: '#E27D5B', 500: '#CF6340',
  600: '#C93A15', 700: '#A83114', 800: '#7A2512', 900: '#4D180C', 950: '#2A0D06',
};
const gold = {
  50: '#FFF8E6', 100: '#FFEDBF', 200: '#FFDE8A', 300: '#EBC57E', 400: '#DDAE58', 500: '#C9962F',
  600: '#C4820C', 700: '#8A5A0B', 800: '#6E4710', 900: '#46300D', 950: '#271A06',
};
const mist = {
  50: '#EEF2FF', 100: '#DCE4FF', 200: '#BFCDFF', 300: '#9FB3FF', 400: '#8299FA', 500: '#6A80EE',
  600: '#4C5DCC', 700: '#4250AD', 800: '#333E82', 900: '#252D5C', 950: '#161A35',
};

/** Legacy accent names: their solid 500-700 shades are buttons and fills, so they all become the one bright action colour. */
const action = { ...volt, 500: '#BFCE63', 600: '#BFCE63', 700: '#A6B64C' };

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        // Three voices (docs/DESIGN.md): display = the statement, sans = the interface, mono = the measurement.
        display: ['"Clash Display"', '"Satoshi"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        sans: ['Satoshi', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"Martian Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        // legacy name: anything still asking for "serif" gets the display face
        serif: ['"Clash Display"', '"Satoshi"', 'ui-sans-serif', 'sans-serif'],
      },
      colors: {
        ink, volt, ember, gold, mist,
        paper: { DEFAULT: '#F3F0E8', deep: '#E9E5DA', line: '#D9D4C7' },
        white: '#F6F3EC',
        // legacy names → semantic scales
        slate: ink, gray: ink, zinc: ink, neutral: ink,
        indigo: action, emerald: action, green: action, teal: volt,
        red: ember, rose: ember, orange: ember, pink: ember,
        amber: gold, yellow: gold,
        violet: { ...mist, 600: '#BFCE63', 700: '#A6B64C' }, purple: mist, sky: mist, blue: mist, cyan: mist, fuchsia: mist,
        brand: volt,
      },
      letterSpacing: { tightest: '-0.045em', display: '-0.035em', eyebrow: '0.12em' },
      transitionTimingFunction: {
        // Emil Kowalski: ease-out for enter/exit, strong custom curves over the CSS defaults.
        out: 'cubic-bezier(0.23, 1, 0.32, 1)',
        'in-out': 'cubic-bezier(0.77, 0, 0.175, 1)',
        drawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
      keyframes: {
        'rise-in': { from: { opacity: 0, transform: 'translateY(8px)', filter: 'blur(6px)' }, to: { opacity: 1, transform: 'none', filter: 'blur(0)' } },
        'scan': { from: { transform: 'translateX(-100%)' }, to: { transform: 'translateX(100%)' } },
        'pulse-dot': { '0%,100%': { opacity: 0.35, transform: 'scale(0.85)' }, '50%': { opacity: 1, transform: 'scale(1)' } },
        'marquee': { from: { transform: 'translateX(0)' }, to: { transform: 'translateX(-50%)' } },
        'caret': { '0%,49%': { opacity: 1 }, '50%,100%': { opacity: 0 } },
        'drift-a': { '0%,100%': { transform: 'translate3d(0,0,0) scale(1)' }, '50%': { transform: 'translate3d(-12vw,8vh,0) scale(1.15)' } },
        'drift-b': { '0%,100%': { transform: 'translate3d(0,0,0) scale(1.1)' }, '50%': { transform: 'translate3d(10vw,-10vh,0) scale(0.9)' } },
        'spin-slow': { to: { transform: 'rotate(360deg)' } },
        'shimmer': { from: { backgroundPosition: '200% 0' }, to: { backgroundPosition: '-200% 0' } },
        'ping-ring': { '0%': { transform: 'scale(0.6)', opacity: 0.8 }, '100%': { transform: 'scale(2.4)', opacity: 0 } },
      },
      animation: {
        'rise-in': 'rise-in 600ms cubic-bezier(0.23, 1, 0.32, 1) both',
        'scan': 'scan 1.6s cubic-bezier(0.77, 0, 0.175, 1) infinite',
        'pulse-dot': 'pulse-dot 1.4s ease-in-out infinite',
        'marquee': 'marquee 40s linear infinite',
        'caret': 'caret 1s steps(1) infinite',
        'marquee-fast': 'marquee 22s linear infinite',
        'drift-a': 'drift-a 26s ease-in-out infinite',
        'drift-b': 'drift-b 32s ease-in-out infinite',
        'spin-slow': 'spin-slow 18s linear infinite',
        'shimmer': 'shimmer 2.4s linear infinite',
        'ping-ring': 'ping-ring 1.8s cubic-bezier(0.23, 1, 0.32, 1) infinite',
      },
    },
  },
  plugins: [],
};
