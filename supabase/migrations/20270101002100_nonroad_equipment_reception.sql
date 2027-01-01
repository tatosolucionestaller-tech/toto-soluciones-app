-- Staged migration: equipment uses a physically verified serial, never a synthetic plate.
-- Existing road-vehicle rows and public.finalize_approved_intake remain compatible.
BEGIN;

ALTER TABLE public.vehicles
  ADD COLUMN asset_type text NOT NULL DEFAULT 'auto',
  ADD COLUMN serial_number text,
  ADD COLUMN equipment_hours numeric,
  ALTER COLUMN plate DROP NOT NULL;

-- Keep the existing unique plate index. PostgreSQL's unique index permits NULLs.
ALTER TABLE public.vehicles
  ADD CONSTRAINT vehicles_asset_identity_check CHECK (
    (asset_type IN ('auto','motorcycle') AND plate IS NOT NULL
      AND btrim(plate) <> '' AND serial_number IS NULL AND equipment_hours IS NULL)
    OR
    (asset_type IN ('jet_ski','boat','sailboat','generator','large_engine')
      AND plate IS NULL AND odometer_km IS NULL AND serial_number IS NOT NULL
      AND length(btrim(serial_number)) BETWEEN 3 AND 80
      AND regexp_replace(upper(serial_number),'[^A-Z0-9]','','g') <> ''
      AND regexp_replace(upper(serial_number),'[^A-Z0-9]','','g') !~ '^(0+|NA|SINSERIE|SINNUMERO|SINPATENTE|NOAPLICA|NOINFORMADO|NOIDENTIFICADO|DESCONOCIDO|UNKNOWN|PENDIENTE)$'
      AND (equipment_hours IS NULL OR equipment_hours BETWEEN 0 AND 1000000))
  );

CREATE UNIQUE INDEX vehicles_client_equipment_serial_unique
  ON public.vehicles (client_id, asset_type, upper(btrim(serial_number)))
  WHERE serial_number IS NOT NULL;

ALTER TABLE public.inspections
  ADD COLUMN equipment_serial_number text,
  ADD COLUMN equipment_hours numeric,
  ADD CONSTRAINT inspections_equipment_reading_check CHECK (
     (equipment_serial_number IS NULL AND equipment_hours IS NULL)
     OR (equipment_serial_number IS NOT NULL AND odometer_km IS NULL
         AND length(btrim(equipment_serial_number)) BETWEEN 3 AND 80
         AND (equipment_hours IS NULL OR equipment_hours BETWEEN 0 AND 1000000))
  );

-- No new grants to service_requests and no relaxation of RLS.
-- Equipment identification is stored with the actual asset and inspection, not
-- rewritten into the customer's original request. New columns inherit existing
-- staff-only vehicles/inspections table grants and policies.

CREATE FUNCTION private.guard_intake_asset_link()
  RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  a text;
  v public.vehicles%rowtype;
BEGIN
  IF NEW.vehicle_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.vehicle_id IS NOT DISTINCT FROM OLD.vehicle_id
     AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id
     AND NEW.inspection_id IS NOT DISTINCT FROM OLD.inspection_id THEN
    RETURN NEW;
  END IF;
  SELECT r.asset_type INTO a FROM public.service_requests r WHERE r.id=NEW.request_id;
  SELECT * INTO v FROM public.vehicles WHERE id=NEW.vehicle_id;
  IF a IS NULL OR v.id IS NULL OR NEW.client_id IS NULL OR v.client_id<>NEW.client_id THEN
    RAISE EXCEPTION 'La ficha del equipo no coincide con el cliente';
  END IF;
  IF a IN ('auto','motorcycle') THEN
    IF v.asset_type NOT IN ('auto','motorcycle') THEN
      RAISE EXCEPTION 'La solicitud vial requiere una ficha vial';
    END IF;
  ELSE
    IF v.asset_type<>a OR v.plate IS NOT NULL OR v.serial_number IS NULL THEN
      RAISE EXCEPTION 'Equipo no vial: usa recepción por número de serie, sin patente ficticia';
    END IF;
    IF NEW.inspection_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.inspections i
       WHERE i.id=NEW.inspection_id AND i.vehicle_id=v.id
         AND upper(btrim(i.equipment_serial_number))=upper(btrim(v.serial_number))
    ) THEN RAISE EXCEPTION 'La inspección no corresponde a la serie del equipo'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_intake_asset_link() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_intake_asset_link
 BEFORE INSERT OR UPDATE OF client_id, vehicle_id, inspection_id ON public.intake_workflow
 FOR EACH ROW EXECUTE FUNCTION private.guard_intake_asset_link();

-- Separate RPC avoids incompatible signature changes to the existing road RPC.
-- No SECURITY DEFINER; all current RLS and staff role requirements apply.
CREATE FUNCTION public.finalize_approved_equipment(
 p_request_id uuid, p_serial_number text, p_equipment_hours numeric,
 p_mechanical_notes text, p_exterior_notes text, p_interior_notes text,
 p_fuel_level smallint, p_confirmed boolean)
 RETURNS TABLE(order_id uuid, order_number bigint, client_id uuid, vehicle_id uuid,
               inspection_id uuid, already_exists boolean)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  flow public.intake_workflow%rowtype;
  req public.service_requests%rowtype;
  serial_clean text := upper(btrim(coalesce(p_serial_number,'')));
  serial_key text;
  customer_name_key text;
  customer_phone_key text;
  client_key uuid;
  asset_key uuid;
  inspection_key uuid;
  repair_key uuid;
  n integer;
BEGIN
  IF auth.uid() IS NULL OR coalesce((SELECT private.current_staff_role()),'')
       NOT IN ('admin','manager','reception') THEN
    RAISE EXCEPTION 'Acceso exclusivo de personal autorizado';
  END IF;
  SELECT * INTO flow FROM public.intake_workflow w WHERE w.request_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR flow.quote_status<>'approved' OR flow.decided_at IS NULL THEN
    RAISE EXCEPTION 'El presupuesto debe estar aprobado';
  END IF;
  SELECT * INTO req FROM public.service_requests r WHERE r.id=p_request_id FOR UPDATE;
  IF NOT FOUND OR req.asset_type NOT IN ('jet_ski','boat','sailboat','generator','large_engine') THEN
    RAISE EXCEPTION 'La recepción por serie solo corresponde a equipos no viales';
  END IF;
  IF flow.repair_order_id IS NOT NULL THEN
    RETURN QUERY
      SELECT o.id,o.order_number,o.client_id,o.vehicle_id,o.inspection_id,TRUE
      FROM public.repair_orders o JOIN public.vehicles v ON v.id=o.vehicle_id
      JOIN public.inspections i ON i.id=o.inspection_id
      WHERE o.id=flow.repair_order_id AND v.asset_type=req.asset_type
        AND v.client_id=o.client_id AND i.vehicle_id=v.id AND v.plate IS NULL
        AND upper(btrim(i.equipment_serial_number))=upper(btrim(v.serial_number));
    IF NOT FOUND THEN RAISE EXCEPTION 'Orden previa con identidad incompatible; requiere revisión manual'; END IF;
    RETURN;
  END IF;
  IF req.status IN ('completed','cancelled') THEN RAISE EXCEPTION 'Solicitud cerrada'; END IF;
  IF p_confirmed IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Confirma recepción e inspección física'; END IF;
  serial_key:=regexp_replace(serial_clean,'[^A-Z0-9]','','g');
  IF length(serial_clean) NOT BETWEEN 3 AND 80 OR serial_key='' OR
     serial_key ~ '^(0+|NA|SINSERIE|SINNUMERO|SINPATENTE|NOAPLICA|NOINFORMADO|NOIDENTIFICADO|DESCONOCIDO|UNKNOWN|PENDIENTE)$'
  THEN RAISE EXCEPTION 'Ingresa un número de serie físico válido, no inventado'; END IF;
  IF nullif(btrim(req.vin),'') IS NOT NULL AND upper(btrim(req.vin))<>serial_clean THEN
    RAISE EXCEPTION 'La serie no coincide con la solicitud; revisa la identidad antes de continuar';
  END IF;
  IF p_equipment_hours IS NOT NULL AND NOT (p_equipment_hours BETWEEN 0 AND 1000000) THEN
    RAISE EXCEPTION 'Horas de equipo inválidas';
  END IF;
  IF length(btrim(coalesce(p_mechanical_notes,''))) NOT BETWEEN 15 AND 2000
    OR length(coalesce(p_exterior_notes,''))>2000
    OR length(coalesce(p_interior_notes,''))>2000
    OR (p_fuel_level IS NOT NULL AND p_fuel_level NOT BETWEEN 0 AND 100)
  THEN RAISE EXCEPTION 'Revisa las observaciones de inspección y el combustible'; END IF;

  customer_name_key:=lower(btrim(req.customer_name));
  customer_phone_key:=regexp_replace(coalesce(req.customer_phone,''),'[^0-9]','','g');
  IF length(customer_name_key)<2 OR length(customer_phone_key)<7 THEN
    RAISE EXCEPTION 'Comprueba la identidad del cliente';
  END IF;
  -- Serialize new fichas of the same normalized customer. No global serial lookup:
  -- the same manufacturer's number on different customers never changes ownership.
  PERFORM pg_advisory_xact_lock(hashtextextended(customer_name_key||'|'||customer_phone_key,20270101));
  IF flow.client_id IS NOT NULL THEN
    SELECT c.id INTO client_key FROM public.clients c
    WHERE c.id=flow.client_id AND lower(btrim(c.full_name))=customer_name_key
      AND regexp_replace(coalesce(c.phone,''),'[^0-9]','','g')=customer_phone_key;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ficha de cliente incompatible; requiere revisión manual'; END IF;
  ELSE
    SELECT count(*),(array_agg(c.id ORDER BY c.id::text))[1] INTO n,client_key
      FROM public.clients c WHERE lower(btrim(c.full_name))=customer_name_key
      AND regexp_replace(coalesce(c.phone,''),'[^0-9]','','g')=customer_phone_key;
    IF n>1 THEN RAISE EXCEPTION 'Fichas duplicadas: revisar manualmente'; END IF;
    IF n=0 THEN
      INSERT INTO public.clients(full_name,phone,email,created_by)
      VALUES(btrim(req.customer_name),btrim(req.customer_phone),
        nullif(lower(btrim(req.customer_email)),''),auth.uid()) RETURNING id INTO client_key;
    END IF;
  END IF;

  IF flow.vehicle_id IS NOT NULL THEN
    SELECT v.id INTO asset_key FROM public.vehicles v
    WHERE v.id=flow.vehicle_id AND v.client_id=client_key AND v.asset_type=req.asset_type
      AND upper(btrim(v.serial_number))=serial_clean FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'La ficha vinculada no coincide con el cliente, tipo o serie'; END IF;
  ELSE
    SELECT v.id INTO asset_key FROM public.vehicles v
      WHERE v.client_id=client_key AND v.asset_type=req.asset_type
        AND upper(btrim(v.serial_number))=serial_clean FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.vehicles(client_id,asset_type,serial_number,plate,make,model,year,engine,
                                  odometer_km,equipment_hours,created_by)
      VALUES(client_key,req.asset_type,serial_clean,NULL,nullif(btrim(req.make),''),
        nullif(btrim(req.model),''),req.model_year,nullif(btrim(req.engine),''),NULL,
        p_equipment_hours,auth.uid()) RETURNING id INTO asset_key;
    END IF;
  END IF;
  -- An unknown reading must not erase a valid previous reading.
  IF p_equipment_hours IS NOT NULL THEN
    UPDATE public.vehicles SET equipment_hours=p_equipment_hours WHERE id=asset_key;
  END IF;

  IF flow.inspection_id IS NOT NULL THEN
    SELECT i.id INTO inspection_key FROM public.inspections i WHERE i.id=flow.inspection_id
      AND i.vehicle_id=asset_key AND i.inspection_type='reception' AND i.status='draft' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'La inspección vinculada no corresponde a esta recepción'; END IF;
    UPDATE public.inspections SET status='completed', odometer_km=NULL,
      equipment_serial_number=serial_clean,equipment_hours=p_equipment_hours,fuel_level=p_fuel_level,
      mechanical_notes=btrim(p_mechanical_notes),exterior_notes=nullif(btrim(p_exterior_notes),''),
      interior_notes=nullif(btrim(p_interior_notes),''),completed_at=now()
    WHERE id=inspection_key;
  ELSE
    INSERT INTO public.inspections(vehicle_id,inspection_type,status,odometer_km,equipment_serial_number,
      equipment_hours,fuel_level,mechanical_notes,exterior_notes,interior_notes,completed_at)
    VALUES(asset_key,'reception','completed',NULL,serial_clean,p_equipment_hours,p_fuel_level,
      btrim(p_mechanical_notes),nullif(btrim(p_exterior_notes),''),nullif(btrim(p_interior_notes),''),now())
    RETURNING id INTO inspection_key;
  END IF;

  UPDATE public.intake_workflow SET client_id=client_key,vehicle_id=asset_key,inspection_id=inspection_key
    WHERE request_id=p_request_id;
  repair_key:=public.convert_intake_to_repair_order(p_request_id);
  -- Keep the same valid status progression and existing immutability triggers.
  IF req.status='received' THEN UPDATE public.service_requests SET status='reviewing' WHERE id=p_request_id; req.status:='reviewing'; END IF;
  IF req.status='reviewing' THEN UPDATE public.service_requests SET status='appointment_proposed' WHERE id=p_request_id; req.status:='appointment_proposed'; END IF;
  IF req.status='appointment_proposed' THEN UPDATE public.service_requests SET status='confirmed' WHERE id=p_request_id; req.status:='confirmed'; END IF;
  IF req.status='confirmed' THEN UPDATE public.service_requests SET status='in_workshop' WHERE id=p_request_id; END IF;

  RETURN QUERY SELECT o.id,o.order_number,o.client_id,o.vehicle_id,o.inspection_id,FALSE
    FROM public.repair_orders o WHERE o.id=repair_key;
END $$;

REVOKE ALL ON FUNCTION public.finalize_approved_equipment(uuid,text,numeric,text,text,text,smallint,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.finalize_approved_equipment(uuid,text,numeric,text,text,text,smallint,boolean)
 TO authenticated;
COMMIT;
