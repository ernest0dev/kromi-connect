# Entregables de solicitudes Internas

## Fuente de verdad

La ficha de Design consulta solicitudes, detalle, timeline, capacidades, archivos y cargas a través de `internalDesignSource`. Las Server Actions antiguas conservan sus firmas públicas, pero delegan las operaciones de Design en ese adaptador. El adaptador es quien autoriza al actor desde la sesión del servidor y las mutaciones de reservas usan RPC atómicas.

Una reserva pertenece al ciclo cuyo `diseno_iniciado_en` es posterior a su `created_at`. Para finalizar, el servidor consulta Drive por el `kromiUploadId` exacto guardado en `appProperties`, valida sus metadatos y `createdTime`, y envía esa fecha verificada a la RPC. La entrega exige una fila `COMPLETE` con `drive_file_id`, `created_at` y `completed_at` posteriores al inicio del ciclo vigente.

## Archivos históricos

Las solicitudes que ya estaban abiertas antes de esta política pueden tener archivos válidos en la carpeta de Drive sin una fila `pendiente_drive_uploads` en estado `COMPLETE`. Esos archivos no se aceptan automáticamente como entregables del ciclo: volver a cargar cada entregable necesario mediante la ficha actual. No se reconstruyen reservas por nombre ni se consideran elegibles archivos arbitrarios de la carpeta.

Las solicitudes ya entregadas conservan sus estados e historial. Una reserva `COMPLETE` histórica solo califica si sus fechas y ciclo cumplen la regla anterior. No se realiza reconciliación masiva de Drive.

## Cancelación de sesiones

`CANCEL_PENDING` conserva la sesión hasta confirmar su revocación; la URI ausente no demuestra que Drive no haya creado una sesión. Si la URI llega después de la cancelación, la activación la persiste manteniendo `CANCEL_PENDING`, y el servidor intenta revocarla antes de terminar la transición. Un error de revocación conserva la URI y permite reintentar desde la ficha, incluso si la solicitud ya fue entregada.

Solo un error pre solicitud o una respuesta HTTP 4xx definitiva permite registrar `SESSION_NEVER_CREATED`. Los errores de red, respuestas 5xx y respuestas exitosas sin URI válida dejan la resolución pendiente porque el resultado externo es ambiguo. `DRIVE_REVOKED` y `SESSION_NEVER_CREATED` quedan registrados en `cancellation_resolution`.
