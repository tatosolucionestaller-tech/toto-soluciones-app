# V33 — recepción de equipos no viales: candidato para entorno aislado

## Activación y flujo

Este PR **no modifica producción ni autoriza clientes reales en la vista previa**.
La migración se prueba primero en una base aislada restaurada. Aplicar la
migración del PR en un entorno de pruebas antes de cargar el frontend V33.
No aplicar el respaldo de reconstrucción a una base de producción existente. Los subdominios de vista previa de Cloudflare no permiten autenticarse, enviar solicitudes ni consultar/decidir presupuestos reales; para el piloto autenticado se necesita otra base/entorno aislados autorizados.

- Auto y moto: conservan patente y kilometraje verificado, incluido cero real.
- Moto de agua, lancha, velero, generador y motor grande: requieren serie
  físicamente verificada, sin inventar patente ni kilometraje. Las horas se
  ingresan si hay lectura disponible; en otro caso se dejan en blanco (NULL).
  Cero es una lectura real. La serie declarada en la solicitud, si existe,
  debe coincidir con la física; en caso de diferencia detener y revisar.
- La ficha queda identificada por cliente + tipo + serie. El mismo equipo
  del mismo cliente se reutiliza; otro cliente nunca queda enlazado por la
  serie solamente. La inspección conserva la lectura de esa recepción.
- La solicitud original conserva lo que declaró el cliente. Las actas de
  equipos usan la serie y horas de la inspección física, no la lectura alegada.
  Un registro opcional de matrícula consignado inicialmente no se convierte
  en patente del equipo y queda en la solicitud.
- El RPC de recepción vial preexistente se mantiene; un guard de vínculo
  impide abrir una reparación de tipo no vial usando una ficha vial.
- No cambia RLS, el presupuesto aprobado, calendario ni aceptación. Nuevo
  RPC SECURITY INVOKER, restringido a admin, manager o recepción.
- Si la base tiene datos históricos con un equipo no vial vinculado a una
  ficha vial previa, no se reclasifica automáticamente. Requiere validación
  manual y un plan de saneamiento antes de producción.

## Verificación

- node --test workflow.test.mjs tests/static-integrity.test.mjs
- PDF: prueba local con TATO_JSPDF_CJS (jsPDF 4.2.1 y Poppler).

Prueba opcional SQL real, offline y con datos exclusivamente ficticios:

1. Instalar @electric-sql/pglite@0.3.16 en un directorio temporal con lockfile.
2. Materializar el respaldo técnico privado en un entorno autorizado. **No
   subir al repositorio el respaldo o el catálogo privado**.
3. Ejecutar con TATO_PGLITE_PATH apuntando al directorio del paquete,
   TATO_BASELINE_DIRECTORY apuntando al directorio padre de las 24 migraciones
   históricas (contiene migrations/), y TATO_SQL_DRIFT_FILE apuntando a la
   recuperación estructural validada; después node tests/equipment-postgres-local.mjs.
   El script restaura una base PostgreSQL local volátil; no consume API de
   Supabase ni datos reales. Auth/Storage administrados están simulados.

La prueba verifica recepción vial y no vial, roles, aprobación previa,
idempotencia, inventar identificador rechazado, titularidad, presupuesto,
avances, confirmación de entrega y pago ficticio con saldo cero. Falta validar
la interfaz autenticada contra una base Supabase de staging real, concurrencia,
entrega/archivado real de PDF, correos, y cierre operativo con cuentas de prueba.
La nueva función no requiere secretos adicionales.
