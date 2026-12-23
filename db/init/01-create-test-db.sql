-- Runs once, when the database volume is first initialised, connected to the `kappa` database.
-- The application database gets citext; then a second database is created for the test suite.
CREATE EXTENSION IF NOT EXISTS citext;

CREATE DATABASE kappa_test OWNER kappa;

\connect kappa_test
CREATE EXTENSION IF NOT EXISTS citext;
