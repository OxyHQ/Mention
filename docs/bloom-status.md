# Estado de la app Bloom de Mention (rama `bloom`)

Foto del 2026-12-10, `origin/bloom` en
[`52d88474b`](https://github.com/OxyHQ/Mention/commit/52d88474b). La rama lleva 526 commits por
delante de `main`, casi todos del 6 al 10 de diciembre. Este documento compara la app Bloom
(`packages/frontend`: `app/`, `components/`, `lib/`, `state/`, `widgets/`) con la app original
(Expo/React Native) de `main`. Sale del código y del historial de git, no de la memoria.

Leyenda: ✅ hecho · 🟡 parcial (se dice qué falta) · ❌ no existe.

Avisos:

- "Hecho" quiere decir que el código está en la rama y compila para web y Android. La mayoría de
  las pantallas no se han probado con una sesión iniciada en un dispositivo.
- [`docs/bloom-parity.md`](bloom-parity.md) es una matriz del 6 de diciembre, con la estructura
  antigua `Sources/`. Ya no está al día; este documento la sustituye como resumen.
- Los commits enlazan a `https://github.com/OxyHQ/Mention/commit/<hash>`.

## Resumen

- **Web (mention.org, en producción desde el 2026-12-11):** cada fusión en `main` que pasa CI se
  compila, se prueba y se despliega sola (`deploy-web.yml`, Worker `mention-web-production`). La
  beta (beta.mention.org) se retiró.
- **Android:** CI compila el Kotlin en cada push. Nunca se ha publicado un build en Play.
- **iOS:** no existe ningún build.
- **Bloquean el lanzamiento, fuera del código de la app:**
  - las notificaciones push están en el código, pero esperan a Firebase para `org.mention.app` (punto 5);
  - no hay builds en las tiendas;
  - falta configurar el cobro de Boost;
- **Fallos visibles:** los cuatro de la revisión (menú «…» del perfil, artículos, «Vote style: Pill», entrada a playlists y
  «Ver más tarde») están arreglados desde el 2026-12-10. Detalle en [Fallos conocidos](#fallos-conocidos).

## Por áreas

### Feed / Home — 🟡 casi completo

- ✅ Pestañas de feeds fijados (Para ti cuando no hay sesión), con el estado de cada una guardado.
- ✅ Esqueleto, vacío, error y sin conexión.
- ✅ Paginado, hilos con sus líneas, los cinco tipos de intersticial, el «What's new?» y la bandeja
  de stories.
- ✅ Tirar para refrescar (nativo), impresiones y teclas j/k.
- 🟡 Falta:
  - (hecho) volver a pulsar Home: en la web sube al principio si estabas abajo y, arriba, vuelve a leer la pestaña
    del feed que tienes delante; en Android igual: sube al principio y, ya arriba, vuelve a leerla (`Tab.onReselect`
    y `TabScrollTargets` de Bloom, probado en el APK);
  - (hecho) un post que falla se queda en su fila («This post could not be displayed.» y reintentar) con el `ErrorBoundary`
    de Bloom, sin tumbar el feed; en Android la fila se dibuja pero Compose no puede capturar el fallo;
  - (hecho) `FeedUpdatePolicy`: cada columna del Deck con «Actualizar en tiempo real» vuelve a leer su feed con cada
    `feed:updated` (Following con el suyo, las demás con el de For You) y, con «Pausar mientras lees», lo guarda hasta que
    vuelves arriba (`.onAwayFromTop` de Bloom); como en la original, una columna no muestra la píldora «N nuevos posts»;
  - (hecho) en la web, la fila se resalta al pasar el ratón y un hilo entero se resalta a la vez (`.hoverHighlight` de Bloom).
- Commits:
  [`4e242f0e6`](https://github.com/OxyHQ/Mention/commit/4e242f0e6),
  [`9dbb5f482`](https://github.com/OxyHQ/Mention/commit/9dbb5f482),
  [`673a97017`](https://github.com/OxyHQ/Mention/commit/673a97017).

### Detalle del post, acciones y menú — 🟡 casi completo

- ✅ Like, voto negativo, guardar y repost: se actualizan al momento y se deshacen si el servidor
  falla.
- ✅ Repost o cita, responder y traducir. Traducir lee los idiomas de la cuenta (`user.languages`) y luego el de la app, como
  la original: a quien lee español e inglés no se le ofrece traducir un post en español. El icono gira mientras traduce y la
  pulsación larga abre «Read this post in» (`PostLanguageSheet`).
- ✅ Compartir: «Enviar a» (cuadrícula de Allo), «Añadir a tu story», copiar enlace y compartir del
  sistema.
- ✅ Todas las filas del menú «…» de la original.
- ✅ Detalle del post: ancestros, árbol de respuestas, preferencias de hilo, barra de respuesta,
  contadores en vivo y páginas de likes, reposts y citas.
- ✅ Un enlace de YouTube, Vimeo, Twitch, Spotify, Apple Music, SoundCloud, Flickr o Bandcamp se reproduce en el post (el
  `WebContent` de Bloom: un iframe en la web, un WebView en Android), con la pregunta de la primera vez («External Media»:
  todos, solo ese proveedor o «No thanks») y lo que el lector eligió en Ajustes › External media; un proveedor oculto se ve
  como enlace. Sin sesión no hay dónde guardar la elección: suena esa vez y vuelve a preguntar. En Android se para al salir de
  la pantalla, como la original.
- ✅ «Thread continuation (n)» se pliega y se despliega como la original (el `Accordion` de Bloom, abierto
  por defecto).
- ✅ «Vote style: Pill» dibuja la píldora de votos (arriba con la puntuación, abajo en rojo) en lugar del corazón, en todas
  las filas al momento. Es un `ButtonGroup` de Bloom: el `ActionGroup` de Bloom aún no lo dibujan ni la web ni Android.
- Commits:
  [`66a65238d`](https://github.com/OxyHQ/Mention/commit/66a65238d),
  [`b988e7142`](https://github.com/OxyHQ/Mention/commit/b988e7142),
  [`52d88474b`](https://github.com/OxyHQ/Mention/commit/52d88474b).

### Composer — 🟡 el editor está completo; faltan las entradas desde fuera

- ✅ `/write` y `/compose`, con respuesta, cita y edición.
- ✅ Hilos y modo Beast.
- ✅ Sugerencias de @menciones y #hashtags.
- ✅ Adjuntos:
  - fotos y vídeos de Oxy con texto alternativo;
  - GIF y emoji;
  - encuesta, fuentes, artículo, evento, sala en vivo, podcast;
  - Mercaria, empleo, colaboradores, lane, ubicación, comunidad.
- ✅ «Publicar como», audiencia, mención privada, ajustes de respuesta y aviso de contenido.
- ✅ Programar, borradores en el dispositivo y en la cuenta, varios idiomas con «Translate with
  AI» y vistas previas de enlaces.
- ✅ `/video-upload` funciona entero dentro de la app.
- ✅ `/compose` lee los enlaces con intención de publicar (`?text=&url=&hashtags=` y el resto de
  [`INTENT_URL.md`](../packages/frontend/docs/INTENT_URL.md), `ComposeIntent.bloom`), con el aviso «Use shared content?» si
  hay borradores. `/write` no lee ninguno, como la original. Solo faltan las claves `thread[N].text`: una ruta de Bloom lee
  sus parámetros por nombre y esas claves no lo son.
- ✅ Recibe texto, enlaces, fotos y vídeos desde el menú Compartir de Android (`shareTarget` de `bloom.json`, Bloom
  `App(shareTarget:)`): abre `/compose` con el texto, y sube a Oxy y adjunta hasta cuatro fotos o vídeos. En la web, la app
  instalada recibe título, texto y enlace (`share_target` del manifiesto).
- ✅ Bloqueo para cuentas supervisadas (`composeEligibility` de la original): hasta saber que la cuenta no está supervisada
  no ofrece ni envía mención privada, «Publicar como», comunidad ni colaboradores (`MentionSupervision`, módulo Session).
- Commits:
  [`8e4e4bce5`](https://github.com/OxyHQ/Mention/commit/8e4e4bce5),
  [`425460303`](https://github.com/OxyHQ/Mention/commit/425460303),
  [`19c3fdffb`](https://github.com/OxyHQ/Mention/commit/19c3fdffb),
  [`ec57cf982`](https://github.com/OxyHQ/Mention/commit/ec57cf982).

### Perfil, pestañas y highlights — 🟡

- ✅ Cabecera con banner, anillo de story, avatar en vivo, Seguir (Oxy) y campana.
- ✅ Highlights.
- ✅ Cada pestaña tiene su propia ruta: posts, respuestas, medios, Watch, Clips, playlists, likes,
  reposts, menciones, feeds, starter packs, listas, writers, lanes, jobs y tienda.
- ✅ Seguidores y seguidos.
- ✅ Diseño del perfil (Ajustes › Editar perfil › Diseño del perfil: Estándar o Publicación; `profileLayout` en los
  ajustes de Mention, por defecto Estándar en todas las cuentas salvo los antiguos canales, que son Publicación). Un perfil Publicación usa en `/@<handle>` la
  plantilla que tenía el canal (cabecera centrada `PublicationHeader`, sin banner, pestaña Writers); `/c/<handle>` y
  `/c/<handle>/about` dejan de existir, sin redirección (la página «no encontrada»). Siguen en `/c/<handle>/` los ajustes,
  insights y tienda de quien opera un canal. El backend (columna, migraciones, API, cabecera SEO) es el PR
  [#2635](https://github.com/OxyHQ/Mention/pull/2635).
- ❌ La pestaña Experiencia dice «Coming soon» (`ProfileScreen.bloom`). La original lee y escribe la experiencia en la API
  de Clarity y los empleadores en el directorio de organizaciones de Oxy, que la app Bloom aún no llama: espera la
  aprobación de esa llamada entre productos. Jobs y Tienda ya los dibuja su módulo (`profileHostedPage`).
- ✅ Editar perfil, con el selector de canción o programa fijado (`ProfileMediaPicker.bloom`, portada de `MediaPickerSheet`):
  Canción o Podcast sobre el catálogo de Syra (`GET /profile/media/search`), escuchar el avance, elegir dónde empieza y
  Guardar o Quitar (`PUT /profile/settings`). Lo abren Editar perfil y el lápiz de tu propio perfil. Editar perfil leía
  la canción fijada de un campo que no existe y siempre ofrecía «Añadir»; ahora la lee de `profileCustomization`.
- ✅ Menú «…» del perfil: Poke (pasa a «Unpoke» al momento y vuelve si el servidor falla), Silenciar,
  Bloquear (pregunta antes) y Denunciar (la hoja de denuncia) hacen lo de la original; sin sesión abren
  el inicio de sesión (`ProfileModeration.bloom`).
- ✅ Tu propio perfil vuelve a ser tuyo: Editar perfil, Analíticas, Ajustes y Lanes (la ruta no le pasaba
  quién lee desde que se fue la app Expo).
- ✅ «Añadir/quitar de listas» abre la hoja de listas; en una cuenta que operas (organización, proyecto,
  bot o canal) el menú no ofrece silenciar ni bloquear y Denunciar sale desactivado, como la original.
- ✅ «Añadir/quitar de starter packs» abre su hoja (`AddToStarterPackSheet.bloom`, portada de la original).
- Probado en el Chrome del Pixel con tu sesión y las escrituras interceptadas (no se envió nada).
- Commits:
  [`404b369c0`](https://github.com/OxyHQ/Mention/commit/404b369c0),
  [`9b22ebf8c`](https://github.com/OxyHQ/Mention/commit/9b22ebf8c),
  [`c70f77a98`](https://github.com/OxyHQ/Mention/commit/c70f77a98),
  [`2e99d28af`](https://github.com/OxyHQ/Mention/commit/2e99d28af).

### Stories (nuevo en Bloom: la original no las tenía) — 🟡, solo en el móvil

- ✅ **Bandeja y visor:**
  - visto, likes, reacciones con emoji, respuestas, lista de quién lo vio;
  - borrar la tuya y silenciar las de otros.
- ✅ **Stickers interactivos en el visor:** votar, deslizar, responder, recordatorio, «Add yours»,
  respuestas y volver a compartir una respuesta.
- ✅ **Editor (Android):**
  - lienzo 9:16, con capas que se mueven, escalan y giran y se ajustan a la zona segura;
  - texto y dibujo (5 pinceles y deshacer);
  - los 18 tipos de capa;
  - stickers animados con Lottie, música, GIF y marcos;
  - borrador en el dispositivo;
  - audiencia: Tu story o Mejores amigos.
- ✅ **Publicar y compartir:** «Añadir a tu story» desde un post o un clip, «Add yours» y volver a
  compartir respuestas.
- 🟡 **Cámara:**
  - tiene visor, flash, zoom, vídeo de hasta 15 s, manos libres y galería;
  - el modo «clip» manda a `/video-upload` y «live» a crear una sala, en lugar de grabar dentro de
    la cámara.
- 🟡 **Highlights y archivo:**
  - crear y editar funciona;
  - página de archivo propia (`/stories/archive`, desde el «…» de tu perfil): la cuadrícula de tus stories, que abre el visor
    con «Añadir a highlight»;
  - «Añadir a highlight» desde tu story en el visor: tus highlights o uno nuevo con la story ya elegida;
  - falta «Denunciar» en las stories de otros.
- ❌ Filtros. Están en curso, sin push todavía.
- ✅ **Mejores amigos:** buscar y añadir personas y quitarlas, en Ajustes › Privacidad › Mejores amigos y desde «Compartir»
  del editor («Editar mejores amigos»).
- La web, a propósito, no crea stories: solo las ve y deja votar y responder.
- Backend en producción: #2613, #2627, #2629 y #2630 (ver [Backend](#cambios-de-backend-ya-en-producción)).
- Commits:
  [`829f7d14a`](https://github.com/OxyHQ/Mention/commit/829f7d14a),
  [`81ce73224`](https://github.com/OxyHQ/Mention/commit/81ce73224),
  [`91aeb96bd`](https://github.com/OxyHQ/Mention/commit/91aeb96bd),
  [`c909f058e`](https://github.com/OxyHQ/Mention/commit/c909f058e),
  [`71434c7f3`](https://github.com/OxyHQ/Mention/commit/71434c7f3),
  [`ef96b7996`](https://github.com/OxyHQ/Mention/commit/ef96b7996).
  Guía del editor: [`packages/frontend/docs/story-editor.md`](../packages/frontend/docs/story-editor.md).

### Watch y Clips — 🟡 (más completo que `main`, que no tiene estas pantallas)

- ✅ **Catálogo `/watch`:** chips de temas, «Seguir viendo», Siguiendo y una fila de clips.
- ✅ **Reproductor `/watch/<id>`:**
  - HLS, con el archivo original si falla;
  - siguiente automático, pantalla final y capítulos;
  - calidad, velocidad, bucle y temporizador (sin PiP, como el reproductor de `main`);
  - retoma donde lo dejaste.
- ✅ **Subtítulos (pistas de Oxy) y transcripción.**
- ✅ **Mini reproductor (dock)** al salir de la página.
- ✅ **`/video-upload` y `/embed/<id>`.**
- ✅ **Clips `/clips`:** visor de reels, rail del autor, doble toque para like y comentarios con
  respuesta fijada y corazón del creador. `/videos` lleva a `/clips`.
- ✅ **Playlists:**
  - guardar en una playlist funciona, y la página de cada playlist también;
  - en tu propio perfil, la pestaña Playlists lista todas las tuyas, «Ver más tarde» primero, con su
    visibilidad (la Library se quitó en [`d0bd62034`](https://github.com/OxyHQ/Mention/commit/d0bd62034)).
- ✅ **Historial:** retomar, «Seguir viendo» y, en Ajustes › Privacidad › Historial de reproducciones, la lista
  con «Quitar del historial», pausar (pregunta antes) y borrarlo todo (pregunta antes)
  (`WatchHistorySettings.bloom`).
- 🟡 **Clips:**
  - (hecho) la burbuja de repost: tu avatar con la marca y «Add a thought…» (traducido), que abre la cita;
  - (hecho) PiP en Android: al salir de la app con un reel sonando, flota en la ventana del sistema, con reproducir
    y pausar y el anterior y el siguiente de la original (`usePipTransportActions`), probado en el Pixel. Como en
    `main`, solo flota Clips: ni el feed ni Watch (su reproductor tenía `allowsPictureInPicture={false}`).
- ✅ Las pistas automáticas dicen «(automáticos)» tras su idioma, como el «generados automáticamente» de YouTube.
- ❌ **Subtítulos automáticos (Kaana):** no están conectados; es una decisión pendiente (ver
  [Antes del lanzamiento](#lo-que-tienes-que-hacer-antes-del-lanzamiento)).
- Commits:
  [`7a675016b`](https://github.com/OxyHQ/Mention/commit/7a675016b),
  [`3bdf2a38b`](https://github.com/OxyHQ/Mention/commit/3bdf2a38b),
  [`729745484`](https://github.com/OxyHQ/Mention/commit/729745484),
  [`f6045c996`](https://github.com/OxyHQ/Mention/commit/f6045c996),
  [`449add950`](https://github.com/OxyHQ/Mention/commit/449add950),
  [`05aa512c7`](https://github.com/OxyHQ/Mention/commit/05aa512c7).

### Explorar y búsqueda — 🟡

- ✅ **Pestañas de Explorar, cada una con su ruta:** Todo, Medios, Tendencias con historial, A quién
  seguir y starter packs.
- ✅ **Búsqueda:**
  - pestañas: Todo, Posts, Usuarios, Feeds, Hashtags, Listas, Packs, Guardados y una nueva de
    Vídeos con filtros;
  - recientes, operadores y filtros;
  - resuelve handles del fediverso.
- ✅ **Temas y tendencias:** `/t/<nombre>`, hashtags con Suscribirse, `/trend-graph` y contexto de
  tema.
- 🟡 Falta:
  - (hecho) `?q=` en la dirección: rellena la caja y busca, también si cambia con Búsqueda delante; al vaciar la caja
    se quita, como la original;
  - (hecho) el bloqueo para cuentas supervisadas: Búsqueda está dentro de `SupervisedFeatureGate`, el mismo de listas y feeds,
    ahora en el módulo Session;
  - (hecho) «No me interesa» oculta la tendencia en todas las superficies durante la visita, como la
    original, que tampoco lo guardaba (`HiddenTrends.bloom`);
  - (hecho) la página de tema tiene «Denunciar» (la hoja de denuncia, `reportedType: trend`) junto a Compartir, y
    el menú «…» (No me interesa, Compartir) solo cuando el tema está en la tanda en vivo, como la original.
- Commits:
  [`e1a8c84dc`](https://github.com/OxyHQ/Mention/commit/e1a8c84dc),
  [`b01c4109c`](https://github.com/OxyHQ/Mention/commit/b01c4109c).

### Actividad y notificaciones — 🟡 la pantalla está hecha; push 🟡 (falta Firebase)

- ✅ Todos los tipos de notificación, agrupados por Hoy, Esta semana y Antes.
- ✅ Pestañas con contador.
- ✅ Marcar leída, marcar todas, borrar y aceptar o rechazar invitaciones de colaboración.
- ✅ Pokes y menciones privadas.
- ✅ En vivo por socket, con el contador en la barra lateral y en las pestañas.
- 🟡 **Notificaciones push:** el código está; falta Firebase para `org.mention.app` (punto 5 de abajo).
  - `Notifications` de la librería estándar de Bloom: FCM en Android, el token y sus renovaciones, los datos de la
    notificación que se toca (también la que abre la app en frío) y el número del icono (la API Badging en la web
    instalada; Android solo pinta el punto del lanzador).
  - `ActivityPush`: registra el token (`POST /notifications/push-token`) al entrar y en cada renovación, lo quita
    (`DELETE`) al apagar el interruptor de Ajustes y al cerrar sesión, pide el permiso la primera vez, y al tocar una
    notificación la marca leída y abre su post, su evento o los chats (si no, Actividad), como `PushNotificationOpener`.
  - Sin `google-services.json` con `org.mention.app`, la app compila y funciona igual, sin token.
  - ❌ Falta la hoja que explicaba el permiso antes de pedirlo (`NotificationPermissionGate`); ahora sale directamente
    el aviso del sistema.
  - La web y iOS no tienen push todavía (Web Push y APNs).
- ✅ Sin conexión, «marcar leída», «marcar todas» y «borrar» se pintan al momento y esperan en cola (por cuenta); al
  volver la red se envían en orden, como las mutaciones de la original (`networkMode: 'online'`).
- Commits:
  [`cea4af71f`](https://github.com/OxyHQ/Mention/commit/cea4af71f),
  [`8141bc74f`](https://github.com/OxyHQ/Mention/commit/8141bc74f).

### Chat (`/chat`, los chats de Allo) — 🟡 nuevo

- ✅ Destino «Chat» en la barra lateral y en el cajón (solo con sesión), sin pestaña abajo. Rutas `/chat` (los chats
  recientes) y `/chat/<id>` (una conversación), una sola pantalla (`app/chat/[[id]].bloom`). Sin sesión, el aviso para
  entrar.
- ✅ Las pantallas son del SDK de Allo (`AlloInboxScreen`, `AlloConversationScreen`); Mention solo pasa la sesión y la
  navegación. Dónde se ven lo decide una función del SDK (`alloChatPlaceHere`):
  - web: las mismas pantallas del SDK dentro de la página de Mention, como X Chat en x.com (sin iframe, decisión del
    dueño del 2026-12-11). La web de Mention es un dispositivo propio: el motor (OpenMLS en wasm) carga solo al abrir
    Chat o al enviar, nunca con la primera página; las llaves, selladas con `SecretVault` (IndexedDB y una llave
    WebCrypto no extraíble); el registro, con el origen de la página como prueba (`localhost` no está en la lista de
    Oxy, así que en el servidor de desarrollo dice «Los chats aún no están disponibles»). La compilación web necesita el
    motor compilado antes (`Allo/packages/engine/scripts/build-wasm.sh`; los flujos de despliegue ya lo hacen).
  - Android sin Allo instalado: las pantallas del SDK dentro de Mention, con «Descargar Allo».
  - Android con Allo instalado: abre Allo en el mismo sitio (`allo://c/<id>`) y el dispositivo de Mention no recibe
    avisos de chat (`notify`). Allo se busca con `InstalledApps` de Bloom (`you.allo.app` en `queries`).
- ✅ Enviar un post desde la hoja de compartir sigue saliendo directo de Mention; lo enviado aparece en Chat (el
  mismo `AlloChat`).
- ✅ `/chat` es `noindex` (la cabecera de la app y `appRoutePolicy` del backend).
- ✅ El backend nuevo de Allo está en producción (2026-12-11): con sesión, la web y Android se registran solos la
  primera vez. Sin registro posible (sin sesión de Oxy válida o sin aserción de la app), la pantalla dice «Los chats aún
  no están disponibles» con Reintentar.
- ❌ Lista y conversación lado a lado en pantallas anchas: el shell de Bloom aún no tiene esa división.
- Probado en el Pixel (web, móvil y escritorio) con datos de prueba en una vista temporal; Android no se probó en el
  dispositivo (la cuenta del Pixel es de solo lectura).

### Listas, feeds, starter packs, comunidades, canales, salas, jobs y demás

| Área                                       | Estado | Qué falta / commits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listas                                     | ✅     | [`1a21d81d9`](https://github.com/OxyHQ/Mention/commit/1a21d81d9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Feeds personalizados y mercado             | ✅     | Un menor no ve feeds con ranking; la búsqueda ignora acentos, se tira para refrescar, un fallo al suscribirse avisa y las estrellas salen en la web (`Rating` de Bloom; en Android, una estrella hasta que Android dibuje `Rating`). [`75d37fe7a`](https://github.com/OxyHQ/Mention/commit/75d37fe7a)                                                                                                                                                                                                                                 |
| Starter packs                              | ✅     | [`c59579f9f`](https://github.com/OxyHQ/Mention/commit/c59579f9f)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Comunidades                                | 🟡     | El panel de la comunidad (`ProfileCommunityPanel.bloom`, dentro de la vista previa de comunidades): «Moderado por» con las caras de sus moderadores (`GET /users/:id/moderators` de Oxy), «Publicar en esta comunidad» (abre `/compose?community=<id>`, que el composer lee desde #2689) y, para sus moderadores, «Editar comunidad». Falta que cada cara abra su perfil: el `AvatarGroup` de Bloom no tiene toque por cara. [`2e99d28af`](https://github.com/OxyHQ/Mention/commit/2e99d28af)                                         |
| Canales `/channels`                        | 🟡     | Los canales pasan a Allo (canales tipo WhatsApp). `/channels` ya no ofrece crear canales y solo lista los tuyos, cada uno un perfil Publicación en `/@<handle>`, hasta que la vista de Allo lo sustituya. [`cdc126934`](https://github.com/OxyHQ/Mention/commit/cdc126934)                                                                                                                                                                                                                                                            |
| Salas en vivo                              | 🟡     | El audio va por LiveKit. La tarjeta de una sala en directo entra al momento (abre su hoja) y la de una programada abre su página, como en la original; `/live-rooms/live/<id>` entra y vuelve a `/live-rooms`. Faltan los selectores de podcast y música del catálogo de Syra (piden endpoints de Syra que la app aún no llama). [`3c2488cdf`](https://github.com/OxyHQ/Mention/commit/3c2488cdf), [`165a52f48`](https://github.com/OxyHQ/Mention/commit/165a52f48), [`97d1cc7f0`](https://github.com/OxyHQ/Mention/commit/97d1cc7f0) |
| Jobs                                       | ✅     | [`58fdb32ec`](https://github.com/OxyHQ/Mention/commit/58fdb32ec)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Memberships, eventos, labelers             | ✅     | [`9c0ede6ac`](https://github.com/OxyHQ/Mention/commit/9c0ede6ac)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Insights                                   | ✅     | La línea de vistas lee el día bajo el ratón (o el dedo que la recorre en Android) en su cabecera. [`b43e2f01d`](https://github.com/OxyHQ/Mention/commit/b43e2f01d)                                                                                                                                                                                                                                                                                                                                                                    |
| Notas de la comunidad, correcciones, lanes | ✅     | [`6dbc6f73f`](https://github.com/OxyHQ/Mention/commit/6dbc6f73f)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Guardados (con carpetas)                   | ✅     | [`0d22605ad`](https://github.com/OxyHQ/Mention/commit/0d22605ad)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Deck                                       | ✅     | Funciona dentro del shell; `/deck` activa el Deck en la web desde `lg` y luego va a `/`, como la original (`app/_layout.web.bloom`). [`edf71e4ab`](https://github.com/OxyHQ/Mention/commit/edf71e4ab)                                                                                                                                                                                                                                                                                                                                 |
| Artículos                                  | ✅     | Se adjuntan desde el composer, y la tarjeta (o «Abrir artículo» del menú) abre el lector a pantalla completa de la original (`PostArticleReader.bloom`), que pide el artículo si el post no trae su cuerpo. [`c3c47caa9`](https://github.com/OxyHQ/Mention/commit/c3c47caa9)                                                                                                                                                                                                                                                          |

### Ajustes — ✅ 30/30

- Están las 28 páginas de la original, más Cuenta y Editar perfil, más los ajustes de perfil y de
  canal (`components/Settings/SettingsPageBody.bloom`).
- 🟡 Plus no muestra el precio estimado en la moneda del lector.
- Commits:
  [`5d021df0a`](https://github.com/OxyHQ/Mention/commit/5d021df0a),
  [`51ad227a7`](https://github.com/OxyHQ/Mention/commit/51ad227a7),
  [`18c2cf780`](https://github.com/OxyHQ/Mention/commit/18c2cf780),
  [`465e8d8b6`](https://github.com/OxyHQ/Mention/commit/465e8d8b6).

### Pagos (Plus y Boost) — 🟡

- ✅ `/plus`, la hoja de pago y la de Boost
  ([`95fee5a47`](https://github.com/OxyHQ/Mention/commit/95fee5a47)).
- ✅ El pago se hace en la página segura de Peable (`checkout.peable.to`). Apple Pay y Google Pay
  salen ahí, no en un formulario dentro de la app.
- 🟡 **Plus:**
  - el checkout está activo en Oxy (`MENTION_PLUS_CHECKOUT_ENABLED`);
  - solo se puede comprar si el catálogo de Oxy dice `purchase: available`.
- ❌ **Boost no puede cobrar:**
  - `BOOST_PEABLE_MERCHANT_ID`, `_MODE`, `_RETURN_URL`, `_TAX_CODE` y `BOOST_TERMS_VERSION` están
    vacíos (`packages/backend/src/config/index.ts`);
  - el secreto del webhook no está enlazado;
  - por eso todo intento de pago devuelve `503 payment_unavailable`.
- Detalle: [`docs/mention-plus-payments.md`](mention-plus-payments.md) (todavía describe la hoja de
  Expo y `mention.earth`) y [`docs/boost.md`](boost.md).

### Bienvenida y sesión — ✅ (no probado en un dispositivo)

- ✅ **Bienvenida nueva:**
  - tres pasos (temas, packs y personas, perfil) y un final;
  - `?preview=1` permite verla otra vez.

  Ver [`welcome.md`](../packages/frontend/docs/welcome.md) y
  [`e8732776f`](https://github.com/OxyHQ/Mention/commit/e8732776f).
- ✅ **Sesión de Oxy:**
  - en Android usa el host nativo (Keystore y la sesión compartida del dispositivo);
  - en la web usa el host web;
  - el inicio de sesión es la hoja de Oxy;
  - las pantallas privadas pasan por `SessionGate`
    ([`5d8a695ae`](https://github.com/OxyHQ/Mention/commit/5d8a695ae)).
- ⚠️ La app depende de la rama `bloom` de `oxy` (OxyCore y OxyServices), que aún no está en `main`
  de oxy.

### SEO y el Worker del edge — ✅ en mention.org

- ✅ **Bloom genera el Worker:**
  - `bloom build web` lo crea a partir de `bloom.json` → `web.documents` (ADR 0013 de Bloom);
  - `deploy/web/wrangler.production.toml` lo sirve como `mention-web-production` en `mention.org/*`;
  - el `main:packages/frontend/worker/index.js` hecho a mano se quitó en
    [`f66d2cf99`](https://github.com/OxyHQ/Mention/commit/f66d2cf99).
- ✅ **Cómo responde una página:**
  - toda dirección que no es un archivo pide al backend sus partes (`X-Bloom-Document: parts`):
    head, JSON-LD, primer frame y status;
  - robots.txt, sitemaps, oEmbed, `/.well-known` y ActivityPub se reenvían tal cual;
- ✅ **Backend:**
  - #2622: SEO de vídeo, `/embed` y `/oembed`;
  - #2623: partes del documento;
  - #2624: identidad del edge;
  - #2625: se quita la redirección `/notifications`;
  - #2610: CORS en local.

  Detalle en [`docs/seo.md`](seo.md).
- ❌ **`BLOOM_EDGE_KEY` sin configurar.**
  - El último deploy dice «No MENTION_BLOOM_EDGE_KEY».
  - Sin la clave, el backend ve a todos los lectores con la IP de Cloudflare (un solo cubo de
    rate limit) y no sabe qué es un bot verificado.
- ❌ **El cambio de mention.org (apex) está pendiente.** Ver
  [Antes del lanzamiento](#lo-que-tienes-que-hacer-antes-del-lanzamiento).
- Nota: Cloudflare pone un desafío a curl en todo menos `/`. Un navegador lo pasa, y el smoke test
  del deploy lo tiene en cuenta.

### Tiempo real — ✅ casi todo

- ✅ **Un solo socket** ([`b437eb9ce`](https://github.com/OxyHQ/Mention/commit/b437eb9ce)):
  - contadores en vivo de los posts;
  - la píldora «N nuevos posts» en Siguiendo;
  - la bandeja de actividad, las tendencias, las salas y los stickers de story;
  - se pausa en segundo plano y se reconecta al cambiar de cuenta;
  - la presencia (`user:presence`): el punto verde en la esquina del avatar del perfil de otra persona mientras está
    conectada, como el `PresenceIndicator` de la original (`MentionLive.watchPresence`, la sala `presence:<id>`);
  - las columnas del Deck con «Actualizar en tiempo real», pausadas mientras lees (`FeedUpdatePolicy`).
- 🟡 Falta:
  - las salas en vivo se consultan cada cinco minutos: la original refrescaba con `rooms:live:updated`, pero el backend
    ya no emite ese evento.

### Widgets de Android — ✅ (no probados en un dispositivo)

- Los cinco de la original: TrendsList, TrendsChips, TrendsCard, TrendingPosts y Following.
- Se generan con Glance y WorkManager desde `widgets/`
  ([`d27596711`](https://github.com/OxyHQ/Mention/commit/d27596711)).
- En iOS no hay widgets.

### App nativa (Android)

| Pieza                                                            | Estado | Notas                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deslizar a la cámara de stories desde Home                       | ✅     | [`42f3b9440`](https://github.com/OxyHQ/Mention/commit/42f3b9440). Cambia respecto a la original, que abría la cámara de posts.                                                                                                                                                                                                                                              |
| Pestañas (Home, Clips, Notificaciones, Perfil) con cajón lateral | ✅     | El deslizamiento entre pestañas lo da el runtime Android de Bloom. [`a02953c50`](https://github.com/OxyHQ/Mention/commit/a02953c50)                                                                                                                                                                                                                                         |
| `/camera` (cámara de posts)                                      | 🟡     | Abre la cámara del sistema, no un visor propio. En la web lleva a `/write`.                                                                                                                                                                                                                                                                                                 |
| Navegador dentro de la app                                       | ✅     | Custom Tab (`Links.kt` de Bloom) solo para http(s). Los esquemas que ejecutan o leen algo (`javascript:`, `data:`, `file:`, `content:`, `intent:`…) no abren nada, en Android y en la web, como la original. `mailto:`, `tel:`, `sms:`, `geo:` y los esquemas de apps (como Allo) siguen yendo al sistema; la original rechazaba también estos últimos en enlaces de posts. |
| App Links (mention.org, beta.mention.org)                        | ✅     | [`5eb267535`](https://github.com/OxyHQ/Mention/commit/5eb267535). Play firma `org.mention.app` con la clave del ecosistema (`B8:AB:37…:A5:8D`, Play Console, 2026-12-11), la que ya lista assetlinks.json: `ANDROID_APP_SIGNING_SHA256` no hace falta.                                                                                                                      |
| Push                                                             | 🟡     | Ver Actividad. Firebase `oxy-apps` con `org.mention.app` (#2930); credencial compartida en SSM.                                                                                                                                                                                                                                                                             |
| Build en Play                                                    | 🟡     | 2.3.0 (versionCode 2003000). `android-release.yml` pasa `checkout-path` al builder de oxy, que monta Bloom, oxy, Gemies y Allo como el árbol del dueño y compila el motor de Allo (arm64-v8a, armeabi-v7a, x86_64). Con pista `none` deja el AAB y los APK como artefacto del run; aún no ha subido nada a Play.                                                            |

### iOS — ❌

- `bloom.json` declara `ios: 17`, pero no hay workflow, build ni publicación.
- El runtime iOS de Bloom aún no tiene la página de cámara a la izquierda ni el navegador dentro de
  la app.
- `APPLE_TEAM_ID` no está puesto, así que no hay Universal Links.
- Los commits que dicen «Android e iOS» solo se probaron en el Pixel.

### Idiomas, tema, accesibilidad y atajos

- ✅ Los 15 idiomas de la original, sin textos en inglés fijos en las vistas: `validate:i18n` falla si
  aparece uno nuevo (`scripts/validate-bloom-literals.mjs`). Quedan en inglés a propósito los nombres de
  idiomas, las cabeceras SEO (las del backend) y las marcas. `scripts/bloom-literals-known.json` ya no declara ningún texto
  (los 7 de `LiveRoomsScreen.bloom` están traducidos).
- ✅ Aviso de cambio de Términos (`TermsNotice` de la original): flota sobre todas las pantallas, web y
  Android (`components/Shell/TermsNotice.bloom`, el banner de oxy), con sus textos en los 15 idiomas.
  Probado en el Pixel: en la web se ve y se cierra (con un aviso simulado); el APK arranca con él encima
  de la app sin estorbar, pero tu cuenta no tiene aviso pendiente, así que en Android no se ha visto el banner.
- ✅ Tema claro, oscuro o del sistema, con el color de la cuenta.
- 🟡 Accesibilidad: unas 400 etiquetas, sin auditoría.
- ✅ Atajos de teclado en la web: n, /, j/k, g h/n/e/s/p, ? y Esc.

## Fallos conocidos

Arreglados el 2026-12-10:

- ~~El menú «…» del perfil no hace nada~~: Poke, Silenciar, Bloquear y Denunciar escriben como la original
  (`ProfileModeration.bloom`, con sus pruebas); la ruta del perfil pasa además quién lee.
- ~~Los artículos no se abren~~: `PostItem` abre su lector cuando nadie le da otro `onArticle`.
- ~~«Vote style: Pill» no tiene efecto~~: `PostActions.bloom` dibuja la píldora.
- ~~Playlists y «Ver más tarde» no se pueden abrir~~: la pestaña Playlists de tu perfil.
- ~~«Compartir» en una tendencia no hace nada~~: comparte su dirección (`shareTrend`).
- ~~Comentarios desactualizados~~ de `app/watch/index.bloom`, `PostInteractions.bloom` y `bloom.json`.
- ~~Textos en inglés fijos~~ y ~~sin aviso de cambio de Términos~~ (ver Idiomas).
- ~~Navegador dentro de la app sin filtrar esquemas~~ (ver App nativa).

Revisión de acabado del 2026-12-11 (controles hechos a mano, textos que se desbordan, contenido que la original
mostraba y huecos), fuera de la banda «A quién seguir» y de los encabezados de sección:

- ~~El botón Seguir no era el `Button` de Bloom~~: `FollowButton` de Bloom es ahora el `Button` (en Android dibujaba su propia
  altura, relleno, esquina y vidrio; en la web su propia letra 14/600), con pruebas que lo vigilan
  (`follow_button_is_the_button.rs`, `Bloom:follow-button.test.ts`). Editar perfil ya era el `Button` sutil neutro de la original. Ojo: la
  etiqueta de Seguir pasa de seminegrita a la del botón (500).
- La raíz siembra el almacén de follows con el grafo del lector (`OxyFollows.seedViewerGraph`, el `useSeedViewerFollowStatuses`
  de la original): cada botón Seguir pinta su estado desde el primer frame sin leerlo por su cuenta. (La diferencia
  «Seguir»/«Siguiendo» en @oxy entre 4350 y 4325 era de cuenta: el Pixel tiene @mercaria en la Bloom y @nate en la original.)
- ~~La línea del autor repetía el handle~~ cuando la cuenta no tiene nombre («nate @nate»); «Reposted by» dice `@handle`.
- ~~Contadores del perfil que desaparecían~~ sin dato: se dibujan las siete categorías, con «—».
- ~~Seguidores y seguidos sin bio~~.
- ~~Sin aviso de post restringido~~ ni ~~«Liked by…»~~ (`KnownLikersRow`) en el detalle.
- Controles a mano pasados a `Button`/`Badge`: Mostrar/Ocultar del aviso de contenido, las píldoras de la nota de la comunidad,
  la píldora de una tendencia, «Te sigue», «Ver» de una comunidad, «más/menos» de un clip, «Cómo se relacionan estas
  tendencias», «Continuar en Mercaria», la gravedad de un bloqueo federado y el punto de no leído de una notificación.
- Nombres, handles y títulos en filas con límite de líneas (idiomas, etiquetadores, miembros, dominios, «By @handle» de un
  feed, filas del editor de stories, líneas de contexto de un post).
- Huecos con `Spacer()` o cajas vacías pasados a `justify` (diálogo de reseña, «Subir vídeo», esqueleto de sala).
- `bloom check` avisa ahora también de: `Text`/`Icon` pulsables dibujados como botón, nombres en filas sin `lines(…)` y cajas
  vacías o `Spacer()` con tamaño.

Quedan de esa revisión: la caja de respuesta fija del detalle del post (`PostReplyFooter`); los colores de las salas en
directo ya eran del tema (y el rojo «en directo», un token). Los títulos de `BaseWidget` y de Pokes son encabezados de sección (otro trabajo). ~~Adjunto de podcast~~
(`PostPodcastCard`). ~~Toque en las marcas de editado y privado~~: cada una es un botón que dice lo que significa, como la
original («This post was edited», «Only visible to the people mentioned»); el historial de ediciones no es público, así que el
lápiz no abre ninguno. Ya estaban hechos: el botón Seguir de cuentas de Mastodon/Bluesky en la búsqueda
(`ExternalActorFollowButton.bloom`), las personas de la red de origen en «Me gusta»/«Reposts» con su Seguir
(`EngagementScreen.bloom`) y el aviso «invita a tus contactos», que la original pone en «Quizá conozcas», no en seguidores
(`ConnectionsScreen.bloom`).

Quedan:

1. **Comentarios desactualizados:** el header de `FeedList.bloom`. No afecta a lo que ve el usuario.

## Cambios de backend ya en producción

El backend se despliega desde `main`; el último deploy es el de #2630, todo en verde. Estos cambios
se hicieron para la app Bloom y ya están en `main` y en `bloom`:

| PR                                                  | Qué                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| [#2610](https://github.com/OxyHQ/Mention/pull/2610) | CORS para la web Bloom en local (`localhost:4350`)                              |
| [#2612](https://github.com/OxyHQ/Mention/pull/2612) | Páginas de Watch y Clips con SEO, `/embed/:id` y `/oembed`                      |
| [#2613](https://github.com/OxyHQ/Mention/pull/2613) | Stories: fotos, vídeos y textos de 24 h                                         |
| [#2614](https://github.com/OxyHQ/Mention/pull/2614) | Un vídeo recién subido dice `processing: true` hasta tener HLS                  |
| [#2615](https://github.com/OxyHQ/Mention/pull/2615) | Historial de Watch con posición, playlists y «Ver más tarde»                    |
| [#2616](https://github.com/OxyHQ/Mention/pull/2616) | Feed de suscripciones, orden de vídeos del canal y filtros de búsqueda de vídeo |
| [#2617](https://github.com/OxyHQ/Mention/pull/2617) | Pistas de subtítulos y póster personalizado desde Oxy                           |
| [#2618](https://github.com/OxyHQ/Mention/pull/2618) | Respuesta fijada y corazón del creador                                          |
| [#2620](https://github.com/OxyHQ/Mention/pull/2620) | Vídeos ordenados de un canal por índices                                        |
| [#2621](https://github.com/OxyHQ/Mention/pull/2621) | Base de CI de bloom                                                             |
| [#2622](https://github.com/OxyHQ/Mention/pull/2622) | SEO de vídeo, sitemap, `/embed` y `/oembed` portados a bloom                    |
| [#2623](https://github.com/OxyHQ/Mention/pull/2623) | El shell web responde al Worker de Bloom con las partes del documento           |
| [#2624](https://github.com/OxyHQ/Mention/pull/2624) | Identidad del edge (IP y bot) solo con la clave compartida                      |
| [#2625](https://github.com/OxyHQ/Mention/pull/2625) | Fuera la redirección `/notifications` → `/activity`                             |
| [#2627](https://github.com/OxyHQ/Mention/pull/2627) | Highlights y archivo de stories                                                 |
| [#2629](https://github.com/OxyHQ/Mention/pull/2629) | Una story puede compartir un post o un clip                                     |
| [#2630](https://github.com/OxyHQ/Mention/pull/2630) | Stickers de story: capas interactivas, respuestas y recordatorios               |

Pendiente: [#2628](https://github.com/OxyHQ/Mention/pull/2628) (señales de interacción con vídeo
para Videos, Watch y Para ti) está abierto con CI en verde, a la espera de tu decisión. Hay una
versión rebasada sobre `bloom` lista en la rama local `backend-video-signals-bloom`.

## Lo que tienes que hacer antes del lanzamiento

1. **Clave del edge (`BLOOM_EDGE_KEY`).**
   - Genera un valor aleatorio de al menos 32 caracteres.
   - Guárdalo en SSM `/oxy/mention/BLOOM_EDGE_KEY`.
   - Añade su ARN a `TASK_SECRET_OVERRIDES_JSON` en `deploy-aws.yml` y `deploy-backend-config.yml`
     de `main`. Hoy esa línea no existe, así que el backend no la leería.
   - Hecho: cada release del backend escribe una clave nueva en SSM y en el Worker
     (`.github/scripts/sync-bloom-edge-key.sh`).
   - Comprueba que la regla `x-verified-bot` existe en la zona mention.org de Cloudflare.
2. **Pagos.**
   - Plus:
     - publica los términos en Legalus;
     - confirma los registros fiscales;
     - haz un ensayo completo de Peable a Stripe;
     - pon el catálogo de Oxy en `purchase: available`.
   - Apple Pay: registra **mention.org** como dominio de wallet en Peable. Hoy solo está
     `mention.earth`. El backend ya sirve el archivo de Apple en todos los hosts.
   - Boost:
     - consigue el merchant aprobado en Peable;
     - rellena `BOOST_PEABLE_*` y `BOOST_TERMS_VERSION`;
     - enlaza el secreto del webhook;
     - pruébalo en modo test.
3. **Subtítulos automáticos con Kaana (decisión tuya).**
   - Hoy `AUTO_CAPTION_TRANSCRIBER = null` (`oxy:packages/api/src/services/autoCaptions.ts`).
   - Para activarlos hacen falta dos cosas: una transcripción de Kaana con tiempos (segmentos con
     inicio y fin), y una relación medida para el worker de assets con un precio y un límite de
     audio que apruebes.
   - Hasta entonces solo se ven las pistas subidas; el reproductor ya está listo.
4. **Android (Play).**
   - Ficha de `org.mention.app` en Play Console (hecha; firma de Play = clave del ecosistema).
   - La clave de subida en Play Console → Integridad de la app debe ser también `B8:AB:37…:A5:8D` (la de CI).
   - En Oxy (staff): el registro de `org.mention.app` con ese certificado (`PUT /applications/:appId/recognition`).
   - Firebase para `org.mention.app` (`google-services.json` nuevo).
   - Lanzar a mano `android-release.yml` (pista `beta`) para el primer build de prueba abierta. Después cada beta sale sola
     (un push que toca la app o el cron diario, con la versión calculada; ver la cabecera del workflow).
5. **Push.** El código está (el módulo `Notifications` de Bloom y `ActivityPush` en la app). Lo que tienes que
   preparar tú:
   - el proyecto `mention-a7a53` era de una cuenta que ya no existe (Mention#2930: la app de Play se compiló sin Firebase
     y no recibía ningún push). Hecho: UN proyecto de Firebase para todas las apps de Oxy, `oxy-apps`, con la app Android
     `org.mention.app`; su `google-services.json` está en la raíz del repo y `bloom.json` (`app.googleServices`) lo lee. FCM
     no necesita huellas SHA. Sin clientes `.dev` (decisión del dueño): los builds de desarrollo no tienen push, y Bloom lo
     trata como normal. Un build `--release` sin cliente para su id avisa, y uno `--store` falla;
   - el proyecto tiene registradas las 30 apps de Oxy: Mention, Gemies, Allo, Peable y Orbit, FAIRWallet, y las Expo
     (Commons, Alia, Syra, Clarity, Nilo, Noted, Atlas, Authenticator, CrowdSource, Dropsea, Move, GoWay, Homiio, Inbox,
     Vibbr, Willo y Willo Frame, Mercaria con Dashboard y POS, y Moovo con Go, Hub y Tracker). El push de las apps Expo
     aún no apunta a él;
   - para iOS, la app `org.mention.app` en Firebase y una clave APNs (.p8) de Apple subida a Firebase;
   - la cuenta de servicio de ese proyecto (permiso de Cloud Messaging), en base64, vive en SSM
     `/oxy/_shared/FIREBASE_SERVICE_ACCOUNT_BASE64`, compartida con Allo (el deploy de Allo la siembra una vez desde su
     secreto de repo; rotarla es `aws ssm put-parameter --overwrite` del dueño); `deploy-aws.yml` y
     `deploy-backend-config.yml` la pasan al backend como `FIREBASE_SERVICE_ACCOUNT_BASE64` (`utils/push.ts`, solo
     tokens `fcm`). Sin ella, producción escribe "PUSH IS OFF IN PRODUCTION" al arrancar;
   - decidir si las cuentas de `earth.mention.app` (la app Expo) siguen recibiendo push durante el cambio.
6. **iOS.**
   - `APPLE_TEAM_ID` (Universal Links).
   - Workflow de build y publicación.
   - No existe nada todavía.
7. **Cambio de mention.org a la app Bloom.**
   - Fusionar `bloom` en `main`.
   - Publicar el compilador de Bloom y rellenar los `PIN-ME` de `deploy-web.yml` (hoy es un
     borrador que falla a propósito).
   - Llevar los paquetes de oxy a `main`.
   - Cambiar la ruta de `wrangler.toml` a `mention.org`. Antes hay que quitar o reemplazar el CNAME
     actual, porque Cloudflare rechaza un custom domain con DNS existente (error 100117).
   - Retirar `apexFrontendProxy` y el Worker `mention-frontend`.
   - Hecho: `TEMPORARY_BETA_ORIGINS` y la beta, retirados.
8. **Ramas de las dependencias.**
   - `deploy-web.yml` y `android-kotlin-bloom.yml` hacen checkout de Bloom y Allo en `main`, y de oxy y
     Gemies en `bloom` hasta que cada uno pase a `main`.
   - También hay que revisar que la ruta `Bloom/ui` de `bloom.json` siga existiendo en el `main` de
     Bloom. Hoy `main` de Bloom aún tiene la estructura antigua, sin `ui/`.

## Cómo probarlo en otro PC

Las dependencias son rutas relativas (`packages/frontend/bloom.json`). La app espera vivir en un
worktree `Mention/.worktrees/<nombre>`, con Bloom, oxy, Gemies y Allo como hermanos de `Mention`.
Es la misma estructura que monta CI.

```bash
mkdir OxyHQ && cd OxyHQ
git clone https://github.com/OxyHQ/Mention.git
git clone https://github.com/OxyHQ/Bloom.git
git clone https://github.com/OxyHQ/oxy.git
git clone -b bloom https://github.com/OxyHQ/Gemies.git
git clone https://github.com/OxyHQ/Allo.git

# la app en un worktree de main, y el enlace que espera para oxy
cd Mention
git worktree add --detach .worktrees/app main
ln -s ../../oxy .worktrees/oxy
cd ..

# el comando bloom (necesita Rust y Bun), desde la checkout de Bloom
cd Bloom && cargo install --locked --path compiler/crates/bloomc --bin bloom && cd ..
#   (en el main antiguo de Bloom la ruta era packages/bloom-language-compiler/crates/bloomc; mira su README)

cd Mention/.worktrees/app/packages/frontend
bloom check          # tipos de todos los módulos
bloom test           # las pruebas *.test.bloom
bloom dev web        # la web en local, recompila al guardar; habla con api.mention.org (CORS admite localhost:4350)
```

- **Android:**
  - Hace falta el Android SDK 37, JDK 17 o superior y Gradle 9.4.1.
  - `bloom build android` genera y compila el proyecto Compose; `bloom run android` lo instala en
    el dispositivo conectado por adb.
  - En CI se compila con `bloom build android --check-only`.
- **Sin compilar nada:**
  - la web está en https://mention.org;
  - el resumen de cada deploy (Actions → «Deploy Web (Bloom)») dice qué commit de cada repo se usó.
- **Ramas:** Mention trabaja solo en `main` (por la cola: `scripts/ship.sh`).

## Estado de CI (2026-12-10)

- «Deploy Web Beta (Bloom)» y «Android Kotlin (Bloom)» están en verde en `52d88474b`.
- El backend en `main` está en verde y desplegado (#2630).
