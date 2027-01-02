# Correo transaccional de documentos: candidato para staging

Este cambio **no está desplegado**. Corrige la incompatibilidad entre la bitácora privada y PostgREST sin exponer el esquema privado. Supabase Auth (confirmación y recuperación) es otro circuito; verificar el SMTP existente y URLs autorizadas por separado. Resend es el proveedor ya previsto para PDF.

## Verificaciones

La reserva y finalización solo conceden EXECUTE a service_role y usan SECURITY INVOKER. El rol de servicio se comprueba dentro del RPC; el JWT se valida en la Edge Function y la tabla de personal determina el rol activo. La dirección sale exclusivamente de la solicitud almacenada. El esquema privado mantiene RLS y no se incorpora a schemas expuestos. El código no incluye claves: los secretos se configuran solo en el servidor.

Las pruebas usan datos ficticios sin enviar correo:
- `npm ci --prefix tests/email-sql && node tests/email-sql/test-rpc.mjs` (PostgreSQL 17 mediante PGlite 0.3.16, contrato de tablas sintético; también se verificó en una restauración aislada de la estructura del proyecto).
- `node --experimental-vm-modules tests/email-edge-mock.mjs` (Node 22+, cliente y proveedor simulados).
- `node tests/email-client-policy.test.mjs` (interacción del botón con mocks).
- `node --test workflow.test.mjs tests/static-integrity.test.mjs` (regresión actual).

## Antes de cualquier despliegue

1. Preparar un entorno aislado sin datos de clientes y restaurar el esquema real por un canal privado. El SQL candidato presupone que existen las tablas y columnas de la versión actual, incluida la bitácora; no es una recuperación del esquema.
2. Crear la migración desde el CLI (`supabase migration new tato_email_rpc`), incorporar el contenido de `supabase/staging/tato-email-rpc.sql`, y aplicarla **únicamente a staging**. Este archivo se conserva fuera de `supabase/migrations` para evitar una aplicación accidental.
3. Ejecutar `tato-email-acl-test.sql` en staging y verificar por Data API: las solicitudes sin sesión o con usuario cliente no pueden invocar los RPC; solo la función Edge con rol de servicio puede reservar/finalizar. Confirmar que private continúa fuera de Data API. Revisar los asesores de seguridad después del cambio.
4. Probar JWT de personal habilitado y deshabilitado, datos ficticios, destinatario de prueba acordado y remitente autorizado (sin añadir proveedor o plan), una sola entrega, duplicados y fallos. Confirmar recepción real y revisar registro; “aceptado por proveedor” no demuestra entrega.
5. Si el proveedor devuelve 5xx, timeout, 409 o respuesta sin identificador, mantener pendiente. No generar un nuevo intento para ese documento sin reconciliar con el proveedor; no asumir que no se envió. Solo un rechazo confirmado y registrado como failed permite un nuevo intento (con cooldown). Una reserva pendiente sigue bloqueando tras 24 horas, incluso con una nueva sesión o navegador. Ante incertidumbre, revisar auditoría y proveedor antes de cualquier cambio manual. El flujo recupera el rechazo confirmado, no borra bitácora.
6. Publicar la versión del frontend/Edge/RPC como conjunto coordinado únicamente después de pruebas y autorización, no mediante la vista previa pública. Si se requiere volver atrás, dejar de ofrecer el envío automático y conservar la bitácora; no borrar registros ni revertir permisos sin revisar dependencias y evidencias.

No se han verificado entregas reales, gestión de credenciales, concurrencia real entre conexiones, funcionamiento de Auth administrado ni configuración DNS. No usar la vista previa con clientes reales.
