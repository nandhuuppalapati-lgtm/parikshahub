-- One Postgres server, one database per service.
-- A service only gets the connection string for its own database,
-- so it cannot read another service's tables.
CREATE DATABASE application;
CREATE DATABASE payment;
CREATE DATABASE allocation;
CREATE DATABASE admitcard;
CREATE DATABASE scoring;
CREATE DATABASE notification;
