-- Wongo Wallet clean PostgreSQL seed (zero mock payments)
TRUNCATE TABLE rides, drivers, tamper_alerts, debug_dumps;

-- Remove temporary mock driver accounts so only real DB accounts remain
DELETE FROM driver_accounts WHERE driver_id IN ('DRV_002', 'DRV_003', 'DRV_004');

-- Clean starter driver account in PostgreSQL (DRV_001 / password: 1234)
INSERT INTO driver_accounts (driver_id, driver_name, vehicle_number, pin_hash)
VALUES (
  'DRV_001',
  'Wongo Driver 1',
  'TN09EV0001',
  '8e95f0ded5eb6957:c0eb54fb7d765193392f4343946dc72473b8c71d4fcc0cbab2393a12976eccd7'
)
ON CONFLICT (driver_id) DO UPDATE SET
  driver_name = EXCLUDED.driver_name,
  vehicle_number = EXCLUDED.vehicle_number,
  pin_hash = EXCLUDED.pin_hash;
