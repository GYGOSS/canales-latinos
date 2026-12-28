# Canales latinos – complemento para Mira+ / Stremio

El proyecto implementa un catálogo filtrado mediante una lista blanca en `channels.json`. Consulta los catálogos de NexoTV y Auto-Scraper y reenvía la solicitud de reproducción al complemento de origen.

## Archivos
- `channels.json`: nombres permitidos y sus categorías.
- `server.js`: servidor del complemento (catálogo, metadatos y streams).
- `render.yaml`: configuración inicial para desplegar en Render.
- `package.json`: dependencias y comando de inicio.

## Despliegue requerido
GitHub almacena el código, pero no ejecuta el complemento. Para usarlo en Mira+ se necesita desplegar como servicio web Node.js 20+ en Render u otro hosting compatible. En Render, crear un nuevo servicio desde este repositorio y usar el blueprint `render.yaml`. Cuando el servicio esté activo, probar primero `/manifest.json` y `/catalog/tv/canales_latinos.json`; luego instalar en Mira+ la URL pública terminada en `/manifest.json`.

## Fuentes
Las direcciones base están definidas en `server.js` y pueden cambiarse con las variables `NEXOTV_BASE` y `AUTOSCRAPER_BASE`. El complemento solo mostrará coincidencias exactas normalizadas con la lista blanca. La disponibilidad depende de que los catálogos de origen respondan y permitan solicitudes desde el hosting.

**Estado:** código fuente preparado en GitHub; todavía no desplegado ni validado contra los dos proveedores. No se debe considerar listo para instalar hasta superar esas pruebas.
