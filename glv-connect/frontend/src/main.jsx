import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App.jsx";

/* ─── GOS-496 · LA TIPOGRAFÍA Y LOS ICONOS VIAJAN CON LA APLICACIÓN ───
   Antes el index.html los pedía a dos servidores públicos de internet
   (fonts.googleapis.com y cdn.jsdelivr.net) cada vez que alguien abría
   GOS. En el servidor propio de la oficina eso significa que el día que
   se cae el enlace —el día que el segundo operador existe para cubrir—
   el servidor sigue ahí, en la red local, y la aplicación igual se ve
   rota: los 129 iconos desaparecen y quedan recuadros vacíos.
   Además el icono se pedía con @latest, así que la versión podía
   cambiar sola, sin un despliegue nuestro, y un CDN comprometido mete
   hojas de estilo arbitrarias dentro del ERP.
   Ahora los empaqueta Vite y salen del mismo servidor que la app. */
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@tabler/icons-webfont/dist/tabler-icons.min.css";

import "./theme.css";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
