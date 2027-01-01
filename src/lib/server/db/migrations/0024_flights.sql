-- Flight tracker: every flight either person has added (active tracking or history) plus sampled
-- ADS-B positions used for the live trail and the all-flights map.
CREATE TABLE flights (
  id TEXT PRIMARY KEY,
  flight_number TEXT NOT NULL,
  callsign_icao TEXT,
  callsign_iata TEXT,
  airline_name TEXT,
  airline_iata TEXT,
  airline_icao TEXT,
  origin_iata TEXT NOT NULL,
  origin_icao TEXT NOT NULL,
  origin_name TEXT NOT NULL,
  origin_city TEXT NOT NULL,
  origin_country TEXT NOT NULL,
  origin_lat REAL NOT NULL,
  origin_lon REAL NOT NULL,
  destination_iata TEXT NOT NULL,
  destination_icao TEXT NOT NULL,
  destination_name TEXT NOT NULL,
  destination_city TEXT NOT NULL,
  destination_country TEXT NOT NULL,
  destination_lat REAL NOT NULL,
  destination_lon REAL NOT NULL,
  departure_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'active', 'landed')),
  added_by TEXT NOT NULL CHECK (added_by IN ('owner', 'partner')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  takeoff_at INTEGER,
  landed_at INTEGER,
  last_seen_at INTEGER,
  live_lat REAL,
  live_lon REAL,
  altitude_ft INTEGER,
  ground_speed_kt REAL,
  heading_deg REAL,
  vertical_rate_fpm INTEGER,
  on_ground INTEGER NOT NULL DEFAULT 0,
  icao24 TEXT,
  registration TEXT,
  aircraft_type TEXT,
  last_polled_at INTEGER
);

CREATE INDEX flights_status_departure ON flights(status, departure_at);
CREATE INDEX flights_departure ON flights(departure_at DESC);

CREATE TABLE flight_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flight_id TEXT NOT NULL REFERENCES flights(id) ON DELETE CASCADE,
  recorded_at INTEGER NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  alt_ft INTEGER,
  ground_speed_kt REAL,
  heading_deg REAL,
  on_ground INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX flight_positions_flight ON flight_positions(flight_id, recorded_at);
