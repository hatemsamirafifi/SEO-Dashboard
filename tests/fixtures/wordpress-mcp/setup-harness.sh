#!/usr/bin/env bash
set -euo pipefail

# Idempotent provisioning script for the disposable Phase 0 WordPress MCP harness.
# - Verifies SHA-256 checksums of downloaded plugin ZIPs before installing.
# - Provisions Site A (Yoast SEO 28.9 + Elementor 4.4.6) and Site B (Rank Math 1.0.285).
# - Seeds EN & AR Gutenberg/Classic/Page/CPT/Media/Elementor/SEO fixtures.
# - Generates fresh local-only Application Passwords in gitignored
#   artifacts/runtime-credentials.json (chmod 600).
#
# Never run against production WordPress sites.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACTS_DIR="${SCRIPT_DIR}/artifacts"
NETWORK_NAME="openseo-wp-mcp-phase0-net"
CREDS_FILE="${ARTIFACTS_DIR}/runtime-credentials.json"
CLI_IMAGE="wordpress:cli-php8.3"

cd "${ARTIFACTS_DIR}"
echo "[phase0] Verifying plugin ZIP SHA-256 checksums..."
sha256sum -c checksums.sha256

wp_site_a() {
  docker run --rm --user 0:0 --network "${NETWORK_NAME}" \
    -v openseo-wp-mcp-phase0-site-a-data:/var/www/html \
    -v "${ARTIFACTS_DIR}:/artifacts:ro" \
    -v "${SCRIPT_DIR}/mu-plugins:/var/www/html/wp-content/mu-plugins:ro" \
    -e WORDPRESS_DB_HOST=wp-mcp-phase0-db:3306 \
    -e WORDPRESS_DB_NAME=wp_site_a \
    -e WORDPRESS_DB_USER=wp_phase0 \
    -e WORDPRESS_DB_PASSWORD=phase0-local-only-db-pass \
    -e WORDPRESS_TABLE_PREFIX=wpa_ \
    "${CLI_IMAGE}" wp --allow-root "$@"
}

wp_site_b() {
  docker run --rm --user 0:0 --network "${NETWORK_NAME}" \
    -v openseo-wp-mcp-phase0-site-b-data:/var/www/html \
    -v "${ARTIFACTS_DIR}:/artifacts:ro" \
    -v "${SCRIPT_DIR}/mu-plugins:/var/www/html/wp-content/mu-plugins:ro" \
    -e WORDPRESS_DB_HOST=wp-mcp-phase0-db:3306 \
    -e WORDPRESS_DB_NAME=wp_site_b \
    -e WORDPRESS_DB_USER=wp_phase0 \
    -e WORDPRESS_DB_PASSWORD=phase0-local-only-db-pass \
    -e WORDPRESS_TABLE_PREFIX=wpb_ \
    "${CLI_IMAGE}" wp --allow-root "$@"
}

wait_http() {
  local url="$1"
  echo "[phase0] Waiting for ${url}..."
  for i in $(seq 1 40); do
    if curl -fsS "${url}" >/dev/null 2>&1 || curl -sS -o /dev/null -w '%{http_code}' "${url}" | grep -qE '^(200|301|302)$'; then
      return 0
    fi
    sleep 2
  done
  echo "[phase0] Timed out waiting for ${url}" >&2
  exit 1
}

wait_http "http://127.0.0.1:18081/"
wait_http "http://127.0.0.1:18082/"

# Generate a tiny valid 1x1 PNG for media fixture upload
node -e '
const fs = require("fs");
const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
fs.writeFileSync(process.argv[1], Buffer.from(b64, "base64"));
' "${ARTIFACTS_DIR}/phase0-fixture.png"

# Ensure wp-content dirs exist and Apache mod_rewrite works inside containers
for cname in openseo-wp-mcp-phase0-site-a openseo-wp-mcp-phase0-site-b; do
  docker exec "${cname}" sh -lc 'mkdir -p /var/www/html/wp-content/upgrade /var/www/html/wp-content/uploads && chown -R www-data:www-data /var/www/html/wp-content/upgrade /var/www/html/wp-content/uploads'
done

echo "[phase0] Installing WordPress core on Site A..."
if ! wp_site_a core is-installed >/dev/null 2>&1; then
  wp_site_a core install \
    --url="http://127.0.0.1:18081" \
    --title="Phase 0 Site A (Yoast + Elementor)" \
    --admin_user="sam_admin_a" \
    --admin_password="Phase0-Local-Admin-A-$(date +%s)" \
    --admin_email="admin-a@example.invalid" \
    --skip-email
fi
wp_site_a rewrite structure '/%postname%/' --hard
for z in mcp-adapter-0.7.4.zip webmastery-3.2.2.zip wordpress-seo.28.0.zip elementor.4.4.6.zip; do
  wp_site_a plugin install "/artifacts/${z}" --force --activate
done

echo "[phase0] Installing WordPress core on Site B..."
if ! wp_site_b core is-installed >/dev/null 2>&1; then
  wp_site_b core install \
    --url="http://127.0.0.1:18082" \
    --title="Phase 0 Site B (Rank Math)" \
    --admin_user="sam_admin_b" \
    --admin_password="Phase0-Local-Admin-B-$(date +%s)" \
    --admin_email="admin-b@example.invalid" \
    --skip-email
fi
wp_site_b rewrite structure '/%postname%/' --hard
for z in mcp-adapter-0.7.4.zip webmastery-3.2.2.zip seo-by-rank-math.1.0.285.zip; do
  wp_site_b plugin install "/artifacts/${z}" --force --activate
done

# Ensure Apache owns all installed plugin/media files
for cname in openseo-wp-mcp-phase0-site-a openseo-wp-mcp-phase0-site-b; do
  docker exec "${cname}" sh -lc 'chown -R www-data:www-data /var/www/html/wp-content/plugins /var/www/html/wp-content/uploads /var/www/html/.htaccess 2>/dev/null || true'
done

# Flush rewrite rules via HTTP/CLI
wp_site_a rewrite flush --hard
wp_site_b rewrite flush --hard

echo "[phase0] Seeding users & fixtures on Site A..."
wp_site_a user get sam_readonly_a >/dev/null 2>&1 || wp_site_a user create sam_readonly_a ro-a@example.invalid --role=sam_seo_reader --user_pass="Phase0-RO-A-$(date +%s)"
wp_site_a user get sam_denied_a >/dev/null 2>&1 || wp_site_a user create sam_denied_a sub-a@example.invalid --role=subscriber --user_pass="Phase0-Sub-A-$(date +%s)"
wp_site_a user get sam_author_a >/dev/null 2>&1 || wp_site_a user create sam_author_a auth-a@example.invalid --role=author --user_pass="Phase0-Auth-A-$(date +%s)"
wp_site_a user get sam_editor_a >/dev/null 2>&1 || wp_site_a user create sam_editor_a ed-a@example.invalid --role=editor --user_pass="Phase0-Ed-A-$(date +%s)"

SEED_A_JSON=$(wp_site_a eval '
$cat_en = wp_insert_term("SEO Guides A", "category", ["slug" => "seo-guides-a"]);
$cat_en_id = is_wp_error($cat_en) ? get_cat_ID("SEO Guides A") : $cat_en["term_id"];
$cat_ar = wp_insert_term("أدلة السيو أ", "category", ["slug" => "seo-guides-ar-a"]);
$cat_ar_id = is_wp_error($cat_ar) ? (get_term_by("slug", "seo-guides-ar-a", "category")->term_id ?? 1) : $cat_ar["term_id"];
$tag_en = wp_insert_term("technical-seo-a", "post_tag", ["slug" => "technical-seo-a"]);
$tag_en_id = is_wp_error($tag_en) ? (get_term_by("slug", "technical-seo-a", "post_tag")->term_id ?? 0) : $tag_en["term_id"];

$en_post_id = wp_insert_post([
  "post_title" => "Site A English Gutenberg SEO Guide",
  "post_name" => "site-a-english-gutenberg-seo-guide",
  "post_status" => "publish",
  "post_type" => "post",
  "post_content" => "<!-- wp:heading --><h2>Technical SEO Checklist</h2><!-- /wp:heading --><!-- wp:paragraph --><p>Learn more in our <a href=\"http://127.0.0.1:18081/site-a-arabic-seo-guide/\">Arabic SEO Guide</a> and our <a href=\"http://127.0.0.1:18081/site-a-classic-editor-post/\">Classic Editor post</a>.</p><!-- /wp:paragraph -->",
  "post_category" => [$cat_en_id],
]);
if ($tag_en_id) wp_set_post_tags($en_post_id, [$tag_en_id]);
update_post_meta($en_post_id, "_yoast_wpseo_title", "Site A Yoast SEO Title | Technical Guide");
update_post_meta($en_post_id, "_yoast_wpseo_metadesc", "Site A Yoast meta description for Gutenberg English post.");
update_post_meta($en_post_id, "_yoast_wpseo_focuskw", "technical seo site a");
update_post_meta($en_post_id, "_yoast_wpseo_canonical", "http://127.0.0.1:18081/site-a-english-gutenberg-seo-guide/");
update_post_meta($en_post_id, "_yoast_wpseo_meta-robots-noindex", "0");
update_post_meta($en_post_id, "_yoast_wpseo_opengraph-title", "Site A OG Title");
update_post_meta($en_post_id, "_yoast_wpseo_opengraph-description", "Site A OG Description");

$ar_post_id = wp_insert_post([
  "post_title" => "دليل تحسين محركات البحث - Site A",
  "post_name" => "site-a-arabic-seo-guide",
  "post_status" => "publish",
  "post_type" => "post",
  "post_content" => "<!-- wp:heading --><h2>أساسيات السيو التقني</h2><!-- /wp:heading --><!-- wp:paragraph --><p>مقال عربي لاختبار قراءة المحتوى والروابط الداخلية إلى <a href=\"http://127.0.0.1:18081/site-a-english-gutenberg-seo-guide/\">الدليل الإنجليزي</a>.</p><!-- /wp:paragraph -->",
  "post_category" => [$cat_ar_id],
]);
update_post_meta($ar_post_id, "_yoast_wpseo_title", "عنوان سيو عربي للموقع أ");
update_post_meta($ar_post_id, "_yoast_wpseo_metadesc", "وصف ميتا عربي عبر Yoast للموقع أ.");

$classic_id = wp_insert_post([
  "post_title" => "Site A Classic Editor Post",
  "post_name" => "site-a-classic-editor-post",
  "post_status" => "publish",
  "post_type" => "post",
  "post_content" => "<h2>Classic Heading</h2><p>Classic HTML paragraph without block comments.</p>",
  "post_category" => [$cat_en_id],
]);

$page_id = wp_insert_post([
  "post_title" => "Site A About Page",
  "post_name" => "site-a-about",
  "post_status" => "publish",
  "post_type" => "page",
  "post_content" => "<!-- wp:paragraph --><p>About Site A fixture page.</p><!-- /wp:paragraph -->",
]);

$elementor_page_id = wp_insert_post([
  "post_title" => "Site A Elementor Landing Page",
  "post_name" => "site-a-elementor-landing",
  "post_status" => "publish",
  "post_type" => "page",
  "post_content" => "<p>Elementor fallback text.</p>",
]);
update_post_meta($elementor_page_id, "_elementor_edit_mode", "builder");
update_post_meta($elementor_page_id, "_elementor_version", "4.4.6");
update_post_meta($elementor_page_id, "_elementor_data", wp_slash(json_encode([[
  "id" => "sec1abc",
  "elType" => "container",
  "settings" => ["flex_direction" => "column"],
  "elements" => [[
    "id" => "wid1xyz",
    "elType" => "widget",
    "widgetType" => "heading",
    "settings" => ["title" => "Site A Elementor Hero Heading", "header_size" => "h1"],
    "elements" => [],
  ]],
]])));

$cpt_id = wp_insert_post([
  "post_title" => "Site A CPT SEO Guide Item",
  "post_name" => "site-a-cpt-guide",
  "post_status" => "publish",
  "post_type" => "seo_guide",
  "post_content" => "<!-- wp:paragraph --><p>Custom post type content on Site A.</p><!-- /wp:paragraph -->",
]);

echo json_encode([
  "gutenbergEnPostId" => $en_post_id,
  "gutenbergArPostId" => $ar_post_id,
  "classicPostId" => $classic_id,
  "pageId" => $page_id,
  "elementorPageId" => $elementor_page_id,
  "cptGuideId" => $cpt_id,
]);
')

MEDIA_A_ID=$(wp_site_a media import /artifacts/phase0-fixture.png --title="Site A Fixture Image" --alt="Site A SEO diagram alt text" --featured_image --post_id="$(echo "${SEED_A_JSON}" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).gutenbergEnPostId)')" --porcelain)

echo "[phase0] Seeding users & fixtures on Site B..."
wp_site_b user get sam_readonly_b >/dev/null 2>&1 || wp_site_b user create sam_readonly_b ro-b@example.invalid --role=sam_seo_reader --user_pass="Phase0-RO-B-$(date +%s)"
wp_site_b user get sam_denied_b >/dev/null 2>&1 || wp_site_b user create sam_denied_b sub-b@example.invalid --role=subscriber --user_pass="Phase0-Sub-B-$(date +%s)"
wp_site_b user get sam_editor_b >/dev/null 2>&1 || wp_site_b user create sam_editor_b ed-b@example.invalid --role=editor --user_pass="Phase0-Ed-B-$(date +%s)"

SEED_B_JSON=$(wp_site_b eval '
$cat_b = wp_insert_term("SEO Guides B", "category", ["slug" => "seo-guides-b"]);
$cat_b_id = is_wp_error($cat_b) ? get_cat_ID("SEO Guides B") : $cat_b["term_id"];

$en_post_id = wp_insert_post([
  "post_title" => "Site B English Rank Math SEO Guide",
  "post_name" => "site-b-english-rank-math-guide",
  "post_status" => "publish",
  "post_type" => "post",
  "post_content" => "<!-- wp:heading --><h2>Site B Rank Math Checklist</h2><!-- /wp:heading --><!-- wp:paragraph --><p>Completely distinct Site B content with overlapping post IDs. Link to <a href=\"http://127.0.0.1:18082/site-b-arabic-guide/\">Arabic Guide B</a>.</p><!-- /wp:paragraph -->",
  "post_category" => [$cat_b_id],
]);
update_post_meta($en_post_id, "rank_math_title", "Site B Rank Math SEO Title | Distinct");
update_post_meta($en_post_id, "rank_math_description", "Site B Rank Math meta description.");
update_post_meta($en_post_id, "rank_math_focus_keyword", "rank math site b");
update_post_meta($en_post_id, "rank_math_canonical_url", "http://127.0.0.1:18082/site-b-english-rank-math-guide/");
update_post_meta($en_post_id, "rank_math_robots", ["index", "follow"]);
update_post_meta($en_post_id, "rank_math_facebook_title", "Site B OG Title");
update_post_meta($en_post_id, "rank_math_facebook_description", "Site B OG Description");

$ar_post_id = wp_insert_post([
  "post_title" => "دليل الموقع ب - Rank Math",
  "post_name" => "site-b-arabic-guide",
  "post_status" => "publish",
  "post_type" => "post",
  "post_content" => "<!-- wp:paragraph --><p>محتوى عربي خاص بالموقع ب لاختبار عزل المواقع.</p><!-- /wp:paragraph -->",
  "post_category" => [$cat_b_id],
]);
echo json_encode([
  "gutenbergEnPostId" => $en_post_id,
  "gutenbergArPostId" => $ar_post_id,
]);
')

MEDIA_B_ID=$(wp_site_b media import /artifacts/phase0-fixture.png --title="Site B Fixture Image" --alt="Site B Rank Math image alt text" --porcelain)

echo "[phase0] Generating fresh local-only Application Passwords..."
make_app_pw_a() {
  wp_site_a user application-password create "$1" "sam-phase0-$(date +%s)-$RANDOM" --porcelain | tr -d '[:space:]'
}
make_app_pw_b() {
  wp_site_b user application-password create "$1" "sam-phase0-$(date +%s)-$RANDOM" --porcelain | tr -d '[:space:]'
}

RO_A_PW="$(make_app_pw_a sam_readonly_a)"
DENY_A_PW="$(make_app_pw_a sam_denied_a)"
AUTH_A_PW="$(make_app_pw_a sam_author_a)"
EDITOR_A_PW="$(make_app_pw_a sam_editor_a)"
ADMIN_A_PW="$(make_app_pw_a sam_admin_a)"
RO_B_PW="$(make_app_pw_b sam_readonly_b)"
DENY_B_PW="$(make_app_pw_b sam_denied_b)"
EDITOR_B_PW="$(make_app_pw_b sam_editor_b)"
ADMIN_B_PW="$(make_app_pw_b sam_admin_b)"

node -e '
const fs = require("fs");
const [outPath, seedA, mediaA, seedB, mediaB, roA, denyA, authA, edA, adminA, roB, denyB, edB, adminB] = process.argv.slice(1);
const data = {
  generatedAt: new Date().toISOString(),
  note: "Disposable local Phase 0 credentials only. Gitignored.",
  siteA: {
    baseUrl: "http://127.0.0.1:18081",
    mcpUrl: "http://127.0.0.1:18081/wp-json/mcp/mcp-adapter-default-server",
    mcpPlainUrl: "http://127.0.0.1:18081/?rest_route=/mcp/mcp-adapter-default-server",
    users: {
      readonly: { username: "sam_readonly_a", appPassword: roA, role: "sam_seo_reader" },
      denied: { username: "sam_denied_a", appPassword: denyA, role: "subscriber" },
      author: { username: "sam_author_a", appPassword: authA, role: "author" },
      editor: { username: "sam_editor_a", appPassword: edA, role: "editor" },
      admin: { username: "sam_admin_a", appPassword: adminA, role: "administrator" },
    },
    fixtures: { ...JSON.parse(seedA), mediaId: Number(mediaA) },
  },
  siteB: {
    baseUrl: "http://127.0.0.1:18082",
    mcpUrl: "http://127.0.0.1:18082/wp-json/mcp/mcp-adapter-default-server",
    mcpPlainUrl: "http://127.0.0.1:18082/?rest_route=/mcp/mcp-adapter-default-server",
    users: {
      readonly: { username: "sam_readonly_b", appPassword: roB, role: "sam_seo_reader" },
      denied: { username: "sam_denied_b", appPassword: denyB, role: "subscriber" },
      editor: { username: "sam_editor_b", appPassword: edB, role: "editor" },
      admin: { username: "sam_admin_b", appPassword: adminB, role: "administrator" },
    },
    fixtures: { ...JSON.parse(seedB), mediaId: Number(mediaB) },
  },
};
fs.writeFileSync(outPath, JSON.stringify(data, null, 2), { mode: 0o600 });
' "${CREDS_FILE}" "${SEED_A_JSON}" "${MEDIA_A_ID}" "${SEED_B_JSON}" "${MEDIA_B_ID}" \
  "${RO_A_PW}" "${DENY_A_PW}" "${AUTH_A_PW}" "${EDITOR_A_PW}" "${ADMIN_A_PW}" \
  "${RO_B_PW}" "${DENY_B_PW}" "${EDITOR_B_PW}" "${ADMIN_B_PW}"
chmod 600 "${CREDS_FILE}"

echo "[phase0] Harness ready! Credentials saved (0600, gitignored) to ${CREDS_FILE}."
