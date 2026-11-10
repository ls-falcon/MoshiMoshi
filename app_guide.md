# Guía de pruebas — MoshiMoshi

Guía para los probadores. La app ya está instalada y con la sesión iniciada: **no hay que registrarse ni crear cuentas**.

## 1. Antes de empezar

- Teléfono de prueba con la app abierta y la sesión iniciada.
- Número virtual de la cuenta: `<NÚMERO VIRTUAL>`.
- Un segundo teléfono para hacer las llamadas.
- Notificaciones permitidas y volumen activo.
- Una sola persona prueba a la vez. El teléfono se pasa de mano en mano.

## 2. Reglas de cada sesión

- No cierres la sesión ni cambies el correo o la contraseña.
- Llama siempre **desde tu propio teléfono** al número virtual.
- Anota la hora de inicio: el historial no se puede borrar y sirve para separar tu sesión.
- Si algo falla, no reinstales la app: anota qué pasó y sigue con el siguiente punto.

## 3. Reinicio entre probadores

Antes de empezar tu sesión, confirma que:

- [ ] La lista blanca y la lista negra no tienen entradas de la sesión anterior.
- [ ] Los prefijos bloqueados de prueba fueron eliminados.
- [ ] El estado del usuario está en **Disponible**.
- [ ] No hay una **Espera de llamada** activa.
- [ ] El buzón de voz está vacío.
- [ ] La app se cerró y volvió a abrir.

## 4. Qué probar

### A. Inicio de la app y sesión

| Acción | Resultado esperado |
|---|---|
| Abrir la app con la sesión ya iniciada | Entra directamente, sin pedir contraseña |
| Cerrar y volver a abrir la app | La sesión se mantiene |
| Dejar la app en segundo plano y volver | No se pierde la sesión |

### B. Perfil

| Acción | Resultado esperado |
|---|---|
| Abrir el perfil | Se ve tu número virtual |
| Editar nombre y apellidos y guardar | Se guardan y se muestran al volver a entrar |
| Borrar el nombre y guardar | La app rechaza el cambio con un mensaje en español |

### C. Estado del usuario

| Acción | Resultado esperado |
|---|---|
| Elegir **Disponible** y recibir una llamada desconocida | Suena el asistente, pregunta el nombre y el motivo, y llega la oferta |
| Elegir **Ocupado** y recibir una llamada desconocida cuyo nombre **no** coincide | No llega oferta; el llamante pasa al buzón tras el motivo |
| Elegir **Ocupado** y recibir una llamada cuyo nombre **sí** coincide | Llega la oferta |
| Elegir **Estricto** y recibir una llamada desconocida | El llamante pasa al buzón sin asistente |

### D. Lista blanca y lista negra

| Acción | Resultado esperado |
|---|---|
| Agregar tu número a la **lista blanca** y llamar | La llamada entra directo, sin asistente y sin preguntas |
| Agregar tu número a la **lista negra** y llamar | La llamada se rechaza |
| Editar una entrada existente | Se guarda el nuevo número y el anterior deja de aplicar |
| Eliminar una entrada | Deja de aplicar de inmediato |
| Agregar un número duplicado | La app avisa que ya existe |
| Importar contactos del teléfono | Se agregan solo los que no están en ninguna lista |
| Un número no puede estar en las dos listas | La app lo impide o lo mueve, nunca lo duplica |

### E. Prefijos bloqueados

| Acción | Resultado esperado |
|---|---|
| Agregar un prefijo con su país (por ejemplo `PE` + `500`) | Aparece en la lista del país |
| Llamar desde un número que empieza con ese prefijo | La llamada se rechaza |
| Eliminar el prefijo y volver a llamar | La llamada ya no se bloquea |
| Volver a agregar el mismo prefijo | Se reactiva sin error |

### F. Espera de llamada (excepción temporal)

| Acción | Resultado esperado |
|---|---|
| Activar **Timbre directo** por 15 minutos | Las llamadas desconocidas suenan directo, sin asistente |
| Activar **Evaluación básica** por 30 minutos | El asistente pregunta, pero la llamada nunca se bloquea |
| Observar la pantalla con la espera activa | Se ve el tiempo restante y el botón de cancelar |
| Cancelar la espera | Vuelve el comportamiento normal al instante |
| Dejar que la espera termine | Avisa que el filtrado normal volvió |
| Activar una espera sin conexión | Se muestra que falta sincronizar con la nube |

### G. Llamada entrante desconocida (asistente)

| Acción | Resultado esperado |
|---|---|
| Llamar desde un número que no está en ninguna lista | El asistente saluda y pregunta por el nombre |
| Decir un nombre que coincide con el perfil | La oferta muestra “Nombre verificado” |
| Decir un nombre distinto | La oferta muestra “Nombre no verificado” |
| No decir nada | El asistente avanza solo tras unos segundos de silencio |
| Hablar del motivo | El texto aparece en pantalla mientras hablas |
| Recibir la oferta | Se ven número, operador, tipo de línea, riesgo y el motivo |
| Pulsar **Contestar** | Se conecta la llamada y se puede hablar con el llamante |
| Pulsar **Rechazar** | La llamada termina |
| Pulsar **Enviar a buzón** | El llamante escucha el saludo del buzón |

### H. Responder con el asistente (TTS)

| Acción | Resultado esperado |
|---|---|
| Enviar “¿De parte de quién?” | El llamante la escucha; la pregunta del motivo **no** se repite |
| Enviar “Llame más tarde” | El llamante pasa al buzón |
| Escribir una frase libre y enviarla | El llamante la escucha con la voz del asistente |
| Intentar enviar una frase durante la pregunta del nombre | La app lo rechaza con un mensaje claro |
| Enviar una frase y esperar respuesta del llamante | El botón queda deshabilitado hasta que el llamante habla, o 10 segundos |
| Conversar varios minutos con el asistente | La oferta se mantiene; no se corta a los 20 segundos |
| Intentar pasarse de 3 minutos interactuando | La llamada pasa al buzón |

### I. Buzón de voz

| Acción | Resultado esperado |
|---|---|
| Dejar un mensaje | Se escucha el saludo y luego el tono antes de grabar |
| Abrir el buzón | Aparece el mensaje con su transcripción |
| Reproducir | Se escucha el audio descargado |
| Descargar un mensaje pendiente | Se descarga y desaparece el estado pendiente |
| Eliminar un mensaje | Se borra el audio y la transcripción |
| Con el buzón vacío | Se muestra un mensaje de vacío, no una pantalla en blanco |

### J. Historial y detalle

| Acción | Resultado esperado |
|---|---|
| Abrir el historial | Se ven las llamadas con fecha, número y estado |
| Abrir el detalle | Se ven duración, operador, riesgo y transcripciones |
| Una llamada bloqueada | Muestra el rango o la lista que la bloqueó |
| Enviar un reporte | Se elige categoría, se puede comentar y se confirma el envío |
| Enviar un reporte sin categoría | La app pide elegir una |

### K. Notificaciones y pantalla bloqueada

| Acción | Resultado esperado |
|---|---|
| Llamada con la app abierta | Aparece la pantalla de oferta al instante |
| Llamada con la app en segundo plano | Llega la notificación y, al abrirla, la oferta |
| Contestar desde la notificación | La llamada se conecta |
| Mensaje de voz nuevo | Llega la notificación con el resumen |
| Llamada en un teléfono bloqueado | Se intenta mostrar la pantalla del sistema; si no aparece, anótalo |

### L. Resiliencia

| Acción | Resultado esperado |
|---|---|
| Activar modo avión y llamar | La llamada se filtra igualmente en la nube |
| Cambiar una lista sin conexión | Se guarda en el teléfono y se sincroniza al volver |
| Cerrar la app durante una oferta | Al abrir, la oferta se descarta si ya venció |
| Perder y recuperar la red | La app se reconecta sola |

## 5. Cinco sesiones

### Sesión 1 — Flujo básico (20 min)

1. Abrir la app y comprobar que la sesión está activa.
2. Editar el nombre y guardarlo.
3. Llamar desde tu teléfono (número desconocido).
4. Decir el nombre y el motivo.
5. Revisar la oferta: número, operador, riesgo y transcripción.
6. Contestar y hablar unos segundos.
7. Colgar y revisar el detalle en el historial.
8. Enviar un reporte con categoría y comentario.

### Sesión 2 — Listas y prefijos (20 min)

1. Agregar tu número a la lista blanca y llamar: debe entrar directo.
2. Quitarlo de la lista blanca, agregarlo a la lista negra y llamar: debe rechazarse.
3. Editar la entrada y comprobar que el número anterior ya no aplica.
4. Eliminar la entrada y llamar: vuelve el asistente.
5. Importar contactos y revisar que no se dupliquen.
6. Agregar el prefijo `500` de `PE` y llamar desde un número que empiece así.
7. Eliminar el prefijo, llamar de nuevo y comprobar que ya no se bloquea.

### Sesión 3 — Disponibilidad y espera (20 min)

1. **Disponible**: llamada desconocida con nombre que coincide → oferta.
2. **Ocupado**: nombre que no coincide → buzón sin oferta.
3. **Ocupado**: nombre que coincide → oferta.
4. **Estricto**: llamada desconocida → buzón sin asistente.
5. Volver a **Disponible**.
6. Activar **Timbre directo** 15 min y llamar: suena directo.
7. Cancelar, activar **Evaluación básica** 30 min y llamar: el asistente pregunta y nunca bloquea.
8. Dejar que termine una espera corta y comprobar el aviso.

### Sesión 4 — Asistente y TTS (25 min)

1. Llamar desde un número desconocido y dejar que el asistente pregunte el nombre.
2. Intentar enviar una frase durante la pregunta del nombre: debe rechazarse.
3. Responder el nombre y esperar la pregunta del motivo.
4. Enviar “¿De parte de quién?” mientras el asistente habla.
5. Comprobar que la pregunta del motivo **no** se repite.
6. Verificar que el botón queda bloqueado hasta que el llamante responde.
7. Escribir una frase libre y enviarla.
8. Mantener la conversación más de 20 segundos y comprobar que la oferta sigue viva.
9. Enviar “Llame más tarde” y comprobar que el llamante pasa al buzón.

### Sesión 5 — Buzón, notificaciones y reportes (20 min)

1. Llamar y pulsar **Enviar a buzón**.
2. Dejar un mensaje después del tono.
3. Esperar la notificación del mensaje de voz.
4. Abrir el buzón, reproducir, descargar y eliminar.
5. Repetir una llamada con la app en segundo plano y contestar desde la notificación.
6. Probar con el teléfono bloqueado y anotar qué aparece.
7. Abrir el historial, revisar el detalle y enviar un reporte.

## 6. Qué **no** reportar como error

- Que el asistente no repita la pregunta que interrumpiste: es el comportamiento buscado.
- Que no puedas enviar frases durante la pregunta del nombre: el nombre es obligatorio.
- Que la app espere hasta 10 segundos la respuesta del llamante antes de dejarte escribir otra frase.
- Que la interacción con el asistente termine a los 3 minutos.
- Que el asistente no indique si la voz es real o sintética: el operador puede no enviar ese dato.
- Que no aparezca la pantalla de llamada con el teléfono bloqueado en algunos equipos: está pendiente.

## 7. Cómo reportar un problema

Anota siempre:

- qué probaste y qué esperabas;
- qué ocurrió realmente;
- la hora exacta y el número desde el que llamaste;
- si la app estaba abierta, en segundo plano o bloqueada;
- una captura de pantalla si es posible.

Formato sugerido:

```
Prueba:        <qué estabas probando>
Esperado:      <qué debía pasar>
Obtenido:      <qué pasó>
Hora:          <hh:mm>
Número:        <desde el que llamaste>
App:           <abierta / segundo plano / bloqueada>
Evidencia:     <captura o nota>
```

## 8. Al terminar tu sesión

- [ ] Dejar el estado en **Disponible**.
- [ ] Cancelar cualquier espera activa.
- [ ] Eliminar las entradas y prefijos que agregaste.
- [ ] Borrar los mensajes de voz de prueba.
- [ ] Avisar al siguiente probador.
