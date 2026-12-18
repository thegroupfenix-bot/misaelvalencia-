import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import RedDeSeguridad from "./components/ui/RedDeSeguridad.jsx";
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

/* GOS-499 · LA RED DE ÚLTIMO RECURSO.
   La red por vista vive dentro de <main> y cubre el panel. Esta cubre lo que
   queda fuera: la cáscara, el menú, el arranque de sesión y el propio App.
   Sin ella, un error en cualquiera de esos sitios sigue dejando la página
   completamente en blanco, que es justo lo que no puede pasar.
   No sustituye a la de adentro: si esta fuera la única, cualquier error se
   llevaría también el menú y el usuario no tendría a dónde ir. */
ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <RedDeSeguridad donde="la aplicación">
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </RedDeSeguridad>
  </React.StrictMode>
);
