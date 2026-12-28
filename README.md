# Canales latinos – complemento para Mira+ / Stremio

## Desplegar gratis en Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/GYGOSS/canales-latinos)

El servicio usa el plan **Free** de Render. No requiere que tengas un servidor propio ni, según la documentación de Render, tarjeta de crédito. En el primer despliegue tendrás que iniciar sesión o crear una cuenta Render y autorizar el acceso al repositorio GitHub. Revisa que el plan seleccionado sea **Free** antes de aprobar.

**Limitación del plan gratuito:** Render apaga el servicio después de 15 minutos sin tráfico y tarda aproximadamente un minuto en volver a arrancar. No garantiza disponibilidad continua. Tiene 750 horas gratuitas de instancia por espacio de trabajo al mes.

## Estado técnico
Este repositorio contiene:
- `channels.json`: lista blanca de canales aprobados y categorías.
- `server.js`: servidor del complemento (catálogo, metadatos y streams).
- `package.json`: dependencias.
- `render.yaml`: configuración de despliegue.

Después de desplegar, hay que probar la URL pública en `/manifest.json` y `/catalog/tv/canales_latinos.json`, y validar la reproducción real. La disponibilidad depende de que NexoTV y Auto-Scraper respondan y permitan solicitudes desde Render. Sus manifiestos no pudieron verificarse desde esta sesión, así que el código aún no está certificado como funcional.

El complemento solo debe considerarse listo para instalar en Mira+ después de esas pruebas.
