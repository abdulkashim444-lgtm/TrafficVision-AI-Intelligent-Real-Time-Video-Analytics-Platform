/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: { extend: {
    colors: { ink:'#070b10', panel:'#0d141c', panel2:'#111b26', line:'rgba(148,184,214,0.14)', accent:'#2dd4bf', accent2:'#38bdf8', warn:'#fbbf24', danger:'#f87171' },
    fontFamily: { sans:['Inter','ui-sans-system','system-ui','Segoe UI','Roboto','sans-serif'], mono:['JetBrains Mono','ui-monospace','SFMono-Regular','monospace'] },
    boxShadow: { glow:'0 0 0 1px rgba(45,212,191,.25), 0 18px 50px -20px rgba(45,212,191,.35)' },
  }},
  plugins: [],
};
