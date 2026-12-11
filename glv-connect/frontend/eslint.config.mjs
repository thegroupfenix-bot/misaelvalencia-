// GOS-266 · Que un identificador inventado no llegue a una pantalla
//
// POR QUÉ EXISTE ESTE ARCHIVO
//
// `vite build` compila una pantalla que referencia una variable que no existe
// sin decir una palabra: JSX es sintácticamente válido, y el fallo aparece al
// RENDERIZAR, como una pantalla en blanco. Cometí ese error dos veces en dos
// ciclos —un estilo que no estaba definido y una función que me inventé— y
// ninguna de las dos la vio el build.
//
// Y al poner esto encontré uno que no era mío: el bloque de NIT duplicado
// estaba pegado en `ClientDetailModal` sin el estado que necesita, así que ese
// modal no se podía pintar. Estaba sin montar, pero era una trampa para quien
// lo conectara.
//
// Una sola regla, `no-undef`. No es un linter de estilo: es el detector de la
// pantalla en blanco, que es lo que el dueño pidió dos veces que no pasara.
export default [
  {
    files: ["src/**/*.{js,jsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: {
        window: "readonly", document: "readonly", navigator: "readonly",
        localStorage: "readonly", sessionStorage: "readonly", fetch: "readonly",
        console: "readonly", setTimeout: "readonly", clearTimeout: "readonly",
        setInterval: "readonly", clearInterval: "readonly",
        alert: "readonly", confirm: "readonly", prompt: "readonly",
        URL: "readonly", URLSearchParams: "readonly", Blob: "readonly",
        FormData: "readonly", AbortController: "readonly", Headers: "readonly",
        Request: "readonly", Response: "readonly",
        File: "readonly", FileReader: "readonly", Image: "readonly",
        location: "readonly", history: "readonly", screen: "readonly",
        requestAnimationFrame: "readonly", cancelAnimationFrame: "readonly",
        ResizeObserver: "readonly", IntersectionObserver: "readonly",
        MutationObserver: "readonly", performance: "readonly",
        crypto: "readonly", atob: "readonly", btoa: "readonly",
        structuredClone: "readonly", queueMicrotask: "readonly",
        TextEncoder: "readonly", TextDecoder: "readonly",
        Event: "readonly", CustomEvent: "readonly", DOMParser: "readonly",
        matchMedia: "readonly", getComputedStyle: "readonly",
        process: "readonly", JSX: "readonly",
      },
    },
    // `Firmas.jsx` lleva un `eslint-disable-next-line
    // react-hooks/exhaustive-deps` escrito antes de que existiera esta
    // configuración. ESLint 9 falla ante una directiva que apunta a una regla
    // que no conoce, así que la regla se declara vacía: la directiva resuelve,
    // no hace nada, y el comentario sigue documentando lo que documentaba. La
    // alternativa era borrarle el comentario a un archivo que no vengo a
    // tocar, o instalar el complemento completo de react-hooks, que no es el
    // trabajo de este ciclo.
    // Y con la regla vacía, la directiva queda «sin usar». Ese aviso saldría
    // siempre, y un aviso permanente enseña a ignorar los avisos: entonces el
    // día que `no-undef` encuentre algo, nadie lo mira.
    linterOptions: { reportUnusedDisableDirectives: "off" },
    plugins: { "react-hooks": { rules: { "exhaustive-deps": { create: () => ({}) } } } },
    rules: { "no-undef": "error" },
  },
];
