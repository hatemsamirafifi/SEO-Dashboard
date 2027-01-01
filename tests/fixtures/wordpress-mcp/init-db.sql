# Disposable Phase 0 databases for WordPress MCP Site A and Site B.
# No production data or credentials.
CREATE DATABASE IF NOT EXISTS `wp_site_a` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS `wp_site_b` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'wp_phase0'@'%' IDENTIFIED BY 'phase0-local-only-db-pass';
GRANT ALL PRIVILEGES ON `wp_site_a`.* TO 'wp_phase0'@'%';
GRANT ALL PRIVILEGES ON `wp_site_b`.* TO 'wp_phase0'@'%';
FLUSH PRIVILEGES;
