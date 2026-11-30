use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_MAX_DEPTH: usize = 5;
const DEFAULT_MAX_FILES: usize = 120;
const DEFAULT_MAX_DEPENDENCIES: usize = 25;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePackageInfo {
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_type: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TechStackInfo {
    pub languages: Vec<String>,
    pub frameworks: Vec<String>,
    pub package_managers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_packages: Option<Vec<WorkspacePackageInfo>>,
    pub dependencies: Vec<String>,
    pub dev_dependencies: Vec<String>,
    pub scripts: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub test_command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_command: Option<String>,
    pub manifests_found: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitContext {
    pub is_git_repo: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub status_short: String,
    pub diff_stat: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcludedSummary {
    pub ignored_by_gitignore: usize,
    pub excluded_by_default: usize,
    pub excluded_sensitive: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectContext {
    pub root_name: String,
    pub root_path: String,
    pub directory_tree: String,
    pub files: Vec<String>,
    pub truncated: bool,
    pub total_files_scanned: usize,
    pub excluded_summary: ExcludedSummary,
    pub tech_stack: TechStackInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git: Option<GitContext>,
    pub scanned_at: String,
    pub estimated_tokens: usize,
}

const DEFAULT_EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    "coverage",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "target",
    ".idea",
    ".vscode",
];

const DEFAULT_EXCLUDED_LOCKFILES: &[&str] = &[
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "cargo.lock",
    "poetry.lock",
    "uv.lock",
    "go.sum",
    "composer.lock",
    "gemfile.lock",
    "pipfile.lock",
];

const DEFAULT_EXCLUDED_BINARY_EXTS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".pdf", ".zip", ".tar", ".gz",
    ".tgz", ".7z", ".rar", ".wasm", ".mp4", ".mp3", ".wav", ".mov", ".woff", ".woff2", ".ttf",
    ".eot", ".otf", ".exe", ".dll", ".so", ".dylib", ".class", ".jar", ".pyc", ".o", ".a", ".map",
];

const SENSITIVE_EXACT_NAMES: &[&str] = &[
    ".env",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "credentials.json",
];

const SENSITIVE_EXTS: &[&str] = &[
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".secrets",
];

fn basename_lower(posix_path: &str) -> String {
    let trimmed = posix_path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(idx) => trimmed[idx + 1..].to_lowercase(),
        None => trimmed.to_lowercase(),
    }
}

pub fn is_sensitive_path(relative_posix_path: &str) -> bool {
    let normalized = relative_posix_path.replace('\\', "/");
    let base = basename_lower(&normalized);
    if base.is_empty() {
        return false;
    }

    if SENSITIVE_EXACT_NAMES.contains(&base.as_str()) {
        return true;
    }

    if base.starts_with(".env") || base.ends_with(".env") {
        return true;
    }

    for ext in SENSITIVE_EXTS {
        if base.ends_with(ext) {
            return true;
        }
    }

    // SSH private key variants (allow .pub public keys)
    if !base.ends_with(".pub") {
        for prefix in ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"] {
            if base == prefix
                || base.starts_with(&format!("{prefix}."))
                || base.starts_with(&format!("{prefix}_"))
                || base.starts_with(&format!("{prefix}-"))
            {
                return true;
            }
        }
    }

    (base.contains("service-account") || base.contains("service_account"))
        && base.ends_with(".json")
}

pub fn is_default_excluded_dir_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    DEFAULT_EXCLUDED_DIRS.contains(&lower.as_str())
}

pub fn is_default_excluded_file(relative_posix_path: &str) -> bool {
    let normalized = relative_posix_path.replace('\\', "/");
    for seg in normalized.split('/').filter(|s| !s.is_empty()) {
        if is_default_excluded_dir_name(seg) {
            return true;
        }
    }

    let base = basename_lower(&normalized);
    if base.is_empty() {
        return false;
    }

    if DEFAULT_EXCLUDED_LOCKFILES.contains(&base.as_str()) {
        return true;
    }

    if base.ends_with(".min.js") || base.ends_with(".min.css") {
        return true;
    }

    if let Some(dot_idx) = base.rfind('.') {
        if dot_idx > 0 {
            let ext = &base[dot_idx..];
            if DEFAULT_EXCLUDED_BINARY_EXTS.contains(&ext) {
                return true;
            }
        }
    }

    false
}

pub fn sanitize_git_output(raw_output: &str, max_lines: usize) -> String {
    let mut safe_lines = Vec::new();
    for raw_line in raw_output.lines() {
        let line = raw_line.trim_end();
        if line.trim().is_empty() {
            continue;
        }

        let candidate_part = if let Some(pipe_idx) = line.find('|') {
            line[..pipe_idx].trim()
        } else {
            // Strip 2-char status prefix from `git status --short` (e.g. " M ", "?? ", "A  ")
            let trimmed_start = line.trim_start();
            if let Some(space_idx) = trimmed_start.find(char::is_whitespace) {
                trimmed_start[space_idx..].trim()
            } else {
                trimmed_start
            }
        };

        let contains_sensitive = candidate_part
            .split(" -> ")
            .map(|p| p.trim().trim_matches('"'))
            .any(|p| !p.is_empty() && is_sensitive_path(p));

        if !contains_sensitive {
            safe_lines.push(line.to_string());
        }

        if safe_lines.len() >= max_lines {
            break;
        }
    }

    safe_lines.join("\n")
}

#[derive(Default)]
struct TreeNode {
    dirs: BTreeMap<String, TreeNode>,
    files: Vec<String>,
}

impl TreeNode {
    fn insert(&mut self, posix_path: &str) {
        let parts: Vec<&str> = posix_path.split('/').filter(|p| !p.is_empty()).collect();
        if parts.is_empty() {
            return;
        }
        let mut current = self;
        for (idx, part) in parts.iter().enumerate() {
            if idx + 1 == parts.len() {
                current.files.push((*part).to_string());
            } else {
                current = current.dirs.entry((*part).to_string()).or_default();
            }
        }
    }

    fn render(&self, depth: usize, out: &mut Vec<String>) {
        let indent = "  ".repeat(depth);
        for (dir_name, child) in &self.dirs {
            out.push(format!("{indent}{dir_name}/"));
            child.render(depth + 1, out);
        }
        let mut sorted_files = self.files.clone();
        sorted_files.sort();
        sorted_files.dedup();
        for file_name in sorted_files {
            out.push(format!("{indent}{file_name}"));
        }
    }
}

pub fn build_compact_tree(paths: &[String]) -> String {
    if paths.is_empty() {
        return "(empty)".to_string();
    }
    let mut root = TreeNode::default();
    for p in paths {
        root.insert(p);
    }
    let mut lines = Vec::new();
    root.render(0, &mut lines);
    lines.join("\n")
}

pub fn estimate_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut other = 0usize;
    for ch in text.chars() {
        let code = ch as u32;
        let is_cjk = (0x4E00..=0x9FFF).contains(&code)
            || (0x3400..=0x4DBF).contains(&code)
            || (0x3000..=0x303F).contains(&code)
            || (0xFF00..=0xFFEF).contains(&code);
        if is_cjk {
            cjk += 1;
        } else {
            other += 1;
        }
    }
    let est = ((cjk as f64) / 1.5 + (other as f64) / 4.0).ceil() as usize;
    est.max(1)
}

fn try_read_manifest(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    fs::read_to_string(path).ok()
}

fn js_framework_label(dep: &str) -> Option<&'static str> {
    match dep {
        "react" | "react-dom" => Some("React"),
        "next" => Some("Next.js"),
        "vue" => Some("Vue"),
        "nuxt" => Some("Nuxt"),
        "svelte" => Some("Svelte"),
        "@sveltejs/kit" => Some("SvelteKit"),
        "@angular/core" => Some("Angular"),
        "express" => Some("Express"),
        "fastify" => Some("Fastify"),
        "hono" => Some("Hono"),
        "@nestjs/core" => Some("NestJS"),
        "koa" => Some("Koa"),
        "vite" => Some("Vite"),
        "vitest" => Some("Vitest"),
        "jest" => Some("Jest"),
        "mocha" => Some("Mocha"),
        "@playwright/test" => Some("Playwright"),
        "tailwindcss" => Some("Tailwind CSS"),
        "prisma" | "@prisma/client" => Some("Prisma"),
        "drizzle-orm" => Some("Drizzle ORM"),
        "zod" => Some("Zod"),
        "@modelcontextprotocol/sdk" => Some("MCP SDK"),
        "@tauri-apps/api" | "@tauri-apps/cli" => Some("Tauri"),
        "electron" => Some("Electron"),
        _ => None,
    }
}

fn python_framework_label(dep: &str) -> Option<&'static str> {
    match dep {
        "fastapi" => Some("FastAPI"),
        "django" => Some("Django"),
        "flask" => Some("Flask"),
        "pydantic" => Some("Pydantic"),
        "sqlalchemy" => Some("SQLAlchemy"),
        "pytest" => Some("pytest"),
        "torch" => Some("PyTorch"),
        "numpy" => Some("NumPy"),
        "pandas" => Some("Pandas"),
        "ruff" => Some("Ruff"),
        "mypy" => Some("mypy"),
        "uvicorn" => Some("Uvicorn"),
        _ => None,
    }
}

fn rust_framework_label(dep: &str) -> Option<&'static str> {
    match dep {
        "tokio" => Some("Tokio"),
        "axum" => Some("Axum"),
        "actix-web" => Some("Actix-web"),
        "rocket" => Some("Rocket"),
        "serde" => Some("Serde"),
        "clap" => Some("Clap"),
        "tauri" => Some("Tauri"),
        "sqlx" => Some("SQLx"),
        "reqwest" => Some("Reqwest"),
        "tracing" => Some("Tracing"),
        _ => None,
    }
}

fn push_unique(vec: &mut Vec<String>, item: impl Into<String>, limit: Option<usize>) {
    let val = item.into();
    if val.is_empty() || vec.contains(&val) {
        return;
    }
    if let Some(max) = limit {
        if vec.len() >= max {
            return;
        }
    }
    vec.push(val);
}

fn parse_package_json_into(
    content: &str,
    rel_path: &str,
    is_root: bool,
    has_pnpm_workspace: bool,
    max_deps: usize,
    stack: &mut TechStackInfo,
    workspace_pkgs: &mut Vec<WorkspacePackageInfo>,
) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(content) else {
        return;
    };
    let Some(obj) = val.as_object() else {
        return;
    };

    let raw_module_type = obj
        .get("type")
        .and_then(|v| v.as_str())
        .filter(|t| *t == "module" || *t == "commonjs")
        .map(String::from);

    if stack.module_type.is_none() {
        stack.module_type = raw_module_type.clone();
    }

    if !is_root {
        if let Some(pkg_name) = obj.get("name").and_then(|v| v.as_str()).map(str::trim) {
            if !pkg_name.is_empty() {
                let dir = rel_path
                    .rfind('/')
                    .map(|idx| rel_path[..idx].to_string())
                    .unwrap_or_else(|| ".".to_string());
                workspace_pkgs.push(WorkspacePackageInfo {
                    name: pkg_name.to_string(),
                    path: dir,
                    module_type: raw_module_type,
                });
            }
        }
    }

    let mut all_deps: Vec<String> = Vec::new();
    if let Some(deps) = obj.get("dependencies").and_then(|v| v.as_object()) {
        for (k, v) in deps {
            if k.starts_with("@types/") {
                continue;
            }
            if v.as_str().is_some_and(|s| s.starts_with("workspace:")) {
                continue;
            }
            push_unique(&mut stack.dependencies, k.as_str(), Some(max_deps));
            all_deps.push(k.clone());
        }
    }

    if let Some(dev_deps) = obj.get("devDependencies").and_then(|v| v.as_object()) {
        for (k, v) in dev_deps {
            if v.as_str().is_some_and(|s| s.starts_with("workspace:")) {
                continue;
            }
            push_unique(&mut stack.dev_dependencies, k.as_str(), Some(max_deps));
            all_deps.push(k.clone());
        }
    }

    let has_ts = all_deps
        .iter()
        .any(|d| d == "typescript" || d == "tsx" || d == "ts-node")
        || obj.get("types").and_then(|v| v.as_str()).is_some();

    if has_ts {
        push_unique(&mut stack.languages, "TypeScript", None);
    } else if is_root {
        push_unique(&mut stack.languages, "JavaScript", None);
    }

    for dep in &all_deps {
        if let Some(fw) = js_framework_label(dep) {
            push_unique(&mut stack.frameworks, fw, None);
        }
    }

    if is_root {
        let pm_raw = obj
            .get("packageManager")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        let pm = if pm_raw.starts_with("pnpm") || has_pnpm_workspace {
            "pnpm"
        } else if pm_raw.starts_with("yarn") {
            "yarn"
        } else if pm_raw.starts_with("bun") {
            "bun"
        } else {
            "npm"
        };
        push_unique(&mut stack.package_managers, pm, None);

        if let Some(scripts) = obj.get("scripts").and_then(|v| v.as_object()) {
            for (k, v) in scripts {
                if let Some(cmd) = v.as_str() {
                    stack
                        .scripts
                        .entry(k.clone())
                        .or_insert_with(|| cmd.to_string());
                }
            }
            if stack.test_command.is_none() && scripts.contains_key("test") {
                stack.test_command = Some(if pm == "npm" {
                    "npm test".to_string()
                } else {
                    format!("{pm} test")
                });
            }
            if stack.build_command.is_none() && scripts.contains_key("build") {
                stack.build_command = Some(if pm == "npm" {
                    "npm run build".to_string()
                } else {
                    format!("{pm} build")
                });
            }
        }
    }
}

fn parse_cargo_toml_into(content: &str, max_deps: usize, stack: &mut TechStackInfo) {
    push_unique(&mut stack.languages, "Rust", None);
    push_unique(&mut stack.package_managers, "cargo", None);

    let mut section = String::new();
    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_lowercase();
            continue;
        }
        if matches!(
            section.as_str(),
            "dependencies" | "workspace.dependencies" | "dev-dependencies" | "build-dependencies"
        ) {
            if let Some(eq_idx) = line.find('=') {
                let dep = line[..eq_idx].trim();
                if !dep.is_empty()
                    && dep
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    if section.starts_with("dev") || section.starts_with("build") {
                        push_unique(&mut stack.dev_dependencies, dep, Some(max_deps));
                    } else {
                        push_unique(&mut stack.dependencies, dep, Some(max_deps));
                    }
                    if let Some(fw) = rust_framework_label(&dep.to_lowercase()) {
                        push_unique(&mut stack.frameworks, fw, None);
                    }
                }
            }
        }
    }

    if stack.test_command.is_none() {
        stack.test_command = Some("cargo test".to_string());
    }
    if stack.build_command.is_none() {
        stack.build_command = Some("cargo build".to_string());
    }
}

fn extract_quoted_items(slice: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut chars = slice.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '"' || ch == '\'' {
            let quote = ch;
            let mut buf = String::new();
            for c in chars.by_ref() {
                if c == quote {
                    break;
                }
                buf.push(c);
            }
            if !buf.is_empty() {
                items.push(buf);
            }
        }
    }
    items
}

fn normalize_py_dep(spec: &str) -> String {
    spec.trim()
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .collect::<String>()
        .to_lowercase()
}

fn parse_pyproject_toml_into(content: &str, max_deps: usize, stack: &mut TechStackInfo) {
    push_unique(&mut stack.languages, "Python", None);

    let mut section = String::new();
    let mut in_array = false;
    let mut is_dev_array = false;
    let mut found_pm = false;

    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_lowercase();
            in_array = false;
            if section.starts_with("tool.poetry") {
                push_unique(&mut stack.package_managers, "poetry", None);
                found_pm = true;
            } else if section.starts_with("tool.uv") {
                push_unique(&mut stack.package_managers, "uv", None);
                found_pm = true;
            }
            if section.contains("pytest") {
                push_unique(&mut stack.frameworks, "pytest", None);
            }
            continue;
        }

        if matches!(
            section.as_str(),
            "project" | "project.optional-dependencies" | "dependency-groups"
        ) {
            if let Some(bracket_idx) = line.find('[') {
                if line[..bracket_idx].contains('=') {
                    is_dev_array = section != "project";
                    let rest = &line[bracket_idx + 1..];
                    let closes = rest.contains(']');
                    let slice = rest.split(']').next().unwrap_or(rest);
                    for raw_item in extract_quoted_items(slice) {
                        let dep = normalize_py_dep(&raw_item);
                        if !dep.is_empty() {
                            if is_dev_array {
                                push_unique(
                                    &mut stack.dev_dependencies,
                                    dep.as_str(),
                                    Some(max_deps),
                                );
                            } else {
                                push_unique(&mut stack.dependencies, dep.as_str(), Some(max_deps));
                            }
                            if let Some(fw) = python_framework_label(&dep) {
                                push_unique(&mut stack.frameworks, fw, None);
                            }
                        }
                    }
                    in_array = !closes;
                    continue;
                }
            } else if in_array {
                let closes = line.contains(']');
                let slice = line.split(']').next().unwrap_or(line);
                for raw_item in extract_quoted_items(slice) {
                    let dep = normalize_py_dep(&raw_item);
                    if !dep.is_empty() {
                        if is_dev_array {
                            push_unique(&mut stack.dev_dependencies, dep.as_str(), Some(max_deps));
                        } else {
                            push_unique(&mut stack.dependencies, dep.as_str(), Some(max_deps));
                        }
                        if let Some(fw) = python_framework_label(&dep) {
                            push_unique(&mut stack.frameworks, fw, None);
                        }
                    }
                }
                if closes {
                    in_array = false;
                }
                continue;
            }
        }
    }

    if !found_pm {
        push_unique(&mut stack.package_managers, "pip", None);
    }

    if stack.test_command.is_none()
        && (stack.frameworks.iter().any(|f| f == "pytest")
            || stack.dependencies.iter().any(|d| d == "pytest")
            || stack.dev_dependencies.iter().any(|d| d == "pytest"))
    {
        let cmd = if stack.package_managers.iter().any(|p| p == "uv") {
            "uv run pytest"
        } else if stack.package_managers.iter().any(|p| p == "poetry") {
            "poetry run pytest"
        } else {
            "pytest"
        };
        stack.test_command = Some(cmd.to_string());
    }
}

fn parse_go_mod_into(content: &str, max_deps: usize, stack: &mut TechStackInfo) {
    push_unique(&mut stack.languages, "Go", None);
    push_unique(&mut stack.package_managers, "go", None);

    let mut in_req = false;
    for raw_line in content.lines() {
        let line = raw_line.split("//").next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("require") && line.ends_with('(') {
            in_req = true;
            continue;
        }
        if in_req && line == ")" {
            in_req = false;
            continue;
        }
        let module_path = if in_req {
            line.split_whitespace().next()
        } else if let Some(rest) = line.strip_prefix("require ") {
            rest.split_whitespace().next()
        } else {
            None
        };
        if let Some(m) = module_path {
            push_unique(&mut stack.dependencies, m, Some(max_deps));
            for (prefix, label) in [
                ("github.com/gin-gonic/gin", "Gin"),
                ("github.com/labstack/echo", "Echo"),
                ("github.com/gofiber/fiber", "Fiber"),
                ("github.com/go-chi/chi", "Chi"),
                ("gorm.io/gorm", "GORM"),
                ("github.com/spf13/cobra", "Cobra"),
                ("google.golang.org/grpc", "gRPC"),
            ] {
                if m == prefix || m.starts_with(&format!("{prefix}/")) {
                    push_unique(&mut stack.frameworks, label, None);
                }
            }
        }
    }

    if stack.test_command.is_none() {
        stack.test_command = Some("go test ./...".to_string());
    }
    if stack.build_command.is_none() {
        stack.build_command = Some("go build ./...".to_string());
    }
}

fn run_git_cmd(root: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(root);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).to_string())
}

fn scan_git_context(root: &Path) -> GitContext {
    let inside = run_git_cmd(root, &["rev-parse", "--is-inside-work-tree"]);
    if inside.as_deref().map(str::trim) != Some("true") {
        return GitContext {
            is_git_repo: false,
            branch: None,
            status_short: String::new(),
            diff_stat: String::new(),
        };
    }

    let branch = run_git_cmd(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let status_short = run_git_cmd(root, &["status", "--short"])
        .map(|s| sanitize_git_output(&s, 40))
        .unwrap_or_default();
    let diff_stat = run_git_cmd(root, &["diff", "--stat"])
        .map(|s| sanitize_git_output(&s, 30))
        .unwrap_or_default();

    GitContext {
        is_git_repo: true,
        branch,
        status_short,
        diff_stat,
    }
}

fn is_sub_package_manifest(rel_posix: &str) -> bool {
    let parts: Vec<&str> = rel_posix.split('/').collect();
    parts.len() == 3
        && matches!(parts[0], "packages" | "apps" | "libs")
        && parts[2] == "package.json"
}

fn format_context_for_token_estimate(ctx: &ProjectContext) -> String {
    let mut out = format!("<project_context name=\"{}\">\n", ctx.root_name);
    out.push_str(&format!(
        "languages: {}\nframeworks: {}\ndependencies: {}\n",
        ctx.tech_stack.languages.join(", "),
        ctx.tech_stack.frameworks.join(", "),
        ctx.tech_stack.dependencies.join(", ")
    ));
    out.push_str(&ctx.directory_tree);
    if let Some(git) = &ctx.git {
        if git.is_git_repo {
            out.push('\n');
            out.push_str(&git.status_short);
            out.push('\n');
            out.push_str(&git.diff_stat);
        }
    }
    out.push_str("\n</project_context>");
    out
}

pub fn scan_workspace_sync(
    target_path: &str,
    max_depth_opt: Option<usize>,
    max_files_opt: Option<usize>,
    include_git: bool,
) -> Result<ProjectContext, String> {
    let raw_path = Path::new(target_path);
    let root = fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.to_path_buf());

    if !root.is_dir() {
        return Err(format!("工作区路径不是有效目录: {}", root.display()));
    }

    let max_depth = max_depth_opt.unwrap_or(DEFAULT_MAX_DEPTH);
    let max_files = max_files_opt.unwrap_or(DEFAULT_MAX_FILES).max(1);

    let mut excluded_by_default = 0usize;
    let mut excluded_sensitive = 0usize;
    let mut ignored_by_gitignore = 0usize;
    let mut truncated = false;
    let mut collected_files: Vec<String> = Vec::new();

    // First pass: count raw total files outside default excluded dirs to estimate gitignore count cleanly,
    // while building the strictly filtered file list using `ignore::WalkBuilder`.
    let walker = WalkBuilder::new(&root)
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .ignore(false)
        .parents(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                if let Some(name) = entry.file_name().to_str() {
                    if is_default_excluded_dir_name(name) {
                        return false;
                    }
                }
            }
            true
        })
        .build();

    let mut seen_rel_set: HashSet<String> = HashSet::new();

    for entry_res in walker {
        let Ok(entry) = entry_res else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }

        let is_dir = entry.file_type().is_some_and(|ft| ft.is_dir());
        let Ok(rel) = entry.path().strip_prefix(&root) else {
            continue;
        };
        let rel_posix = rel.to_string_lossy().replace('\\', "/");
        if rel_posix.is_empty() {
            continue;
        }

        if is_dir {
            // If a non-excluded directory sits at depth > max_depth, mark truncated
            if entry.depth() > max_depth {
                truncated = true;
            }
            continue;
        }

        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }

        // 1. Security first: sensitive files are ALWAYS blocked regardless of .gitignore
        if is_sensitive_path(&rel_posix) {
            excluded_sensitive += 1;
            continue;
        }

        // 2. Default exclusions (lockfiles, binaries, minified assets)
        if is_default_excluded_file(&rel_posix) {
            excluded_by_default += 1;
            continue;
        }

        // 3. Depth cap (depth 0 = root file, depth 1 = 1 subdir deep)
        let depth = rel_posix.matches('/').count();
        if depth > max_depth {
            truncated = true;
            continue;
        }

        if seen_rel_set.insert(rel_posix.clone()) {
            collected_files.push(rel_posix);
        }
    }

    // Count top-level excluded default dirs + .gitignore-filtered entries lightly for diagnostics
    if let Ok(entries) = fs::read_dir(&root) {
        for item in entries.flatten() {
            if let Ok(ft) = item.file_type() {
                if let Some(name) = item.file_name().to_str() {
                    if ft.is_dir() && is_default_excluded_dir_name(name) {
                        excluded_by_default += 1;
                    } else if ft.is_file()
                        && is_sensitive_path(name)
                        && !seen_rel_set.contains(name)
                    {
                        // Already excluded by .gitignore or our filter; ensure sensitive counter reflects hidden .env*
                        if excluded_sensitive == 0 {
                            excluded_sensitive += 1;
                        }
                    } else if ft.is_file()
                        && !is_sensitive_path(name)
                        && !is_default_excluded_file(name)
                        && !seen_rel_set.contains(name)
                    {
                        ignored_by_gitignore += 1;
                    }
                }
            }
        }
    }

    collected_files.sort();
    let total_files_scanned = collected_files.len();
    if collected_files.len() > max_files {
        collected_files.truncate(max_files);
        truncated = true;
    }

    // Collect tech stack manifests
    let has_pnpm_workspace = root.join("pnpm-workspace.yaml").is_file();
    let mut tech_stack = TechStackInfo {
        languages: Vec::new(),
        frameworks: Vec::new(),
        package_managers: Vec::new(),
        module_type: None,
        workspace_packages: None,
        dependencies: Vec::new(),
        dev_dependencies: Vec::new(),
        scripts: BTreeMap::new(),
        test_command: None,
        build_command: None,
        manifests_found: Vec::new(),
    };
    let mut workspace_pkgs: Vec<WorkspacePackageInfo> = Vec::new();

    if let Some(content) = try_read_manifest(&root.join("package.json")) {
        push_unique(&mut tech_stack.manifests_found, "package.json", None);
        parse_package_json_into(
            &content,
            "package.json",
            true,
            has_pnpm_workspace,
            DEFAULT_MAX_DEPENDENCIES,
            &mut tech_stack,
            &mut workspace_pkgs,
        );
    }

    for sub_rel in collected_files
        .iter()
        .filter(|p| is_sub_package_manifest(p))
        .take(12)
    {
        if let Some(content) = try_read_manifest(&root.join(sub_rel)) {
            push_unique(&mut tech_stack.manifests_found, sub_rel.as_str(), None);
            parse_package_json_into(
                &content,
                sub_rel,
                false,
                has_pnpm_workspace,
                DEFAULT_MAX_DEPENDENCIES,
                &mut tech_stack,
                &mut workspace_pkgs,
            );
        }
    }

    if let Some(content) = try_read_manifest(&root.join("pyproject.toml")) {
        push_unique(&mut tech_stack.manifests_found, "pyproject.toml", None);
        parse_pyproject_toml_into(&content, DEFAULT_MAX_DEPENDENCIES, &mut tech_stack);
    }

    if let Some(content) = try_read_manifest(&root.join("Cargo.toml")) {
        push_unique(&mut tech_stack.manifests_found, "Cargo.toml", None);
        parse_cargo_toml_into(&content, DEFAULT_MAX_DEPENDENCIES, &mut tech_stack);
    }

    if let Some(content) = try_read_manifest(&root.join("go.mod")) {
        push_unique(&mut tech_stack.manifests_found, "go.mod", None);
        parse_go_mod_into(&content, DEFAULT_MAX_DEPENDENCIES, &mut tech_stack);
    }

    // Drop redundant JavaScript fallback when TypeScript is present
    if tech_stack.languages.iter().any(|l| l == "TypeScript") {
        tech_stack.languages.retain(|l| l != "JavaScript");
    }

    if !workspace_pkgs.is_empty() {
        tech_stack.workspace_packages = Some(workspace_pkgs);
    }

    let directory_tree = build_compact_tree(&collected_files);
    let clean_root_path = root
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let root_name = Path::new(&clean_root_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&clean_root_path)
        .to_string();

    let git = if include_git {
        Some(scan_git_context(&root))
    } else {
        None
    };

    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut ctx = ProjectContext {
        root_name,
        root_path: clean_root_path,
        directory_tree,
        files: collected_files,
        truncated,
        total_files_scanned,
        excluded_summary: ExcludedSummary {
            ignored_by_gitignore,
            excluded_by_default,
            excluded_sensitive,
        },
        tech_stack,
        git,
        scanned_at: format!("unix:{secs}"),
        estimated_tokens: 0,
    };

    let snapshot = format_context_for_token_estimate(&ctx);
    ctx.estimated_tokens = estimate_tokens(&snapshot);
    Ok(ctx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn write_test_file(root: &Path, rel: &str, content: &str) {
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(full, content).unwrap();
    }

    #[test]
    fn respects_gitignore_and_strictly_blocks_sensitive_and_default_excluded_files() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_test_file(root, ".gitignore", "*.log\ntmp/\n!important.log\n!.env\n");
        write_test_file(
            root,
            "package.json",
            r#"{
              "name": "sample-mono",
              "type": "module",
              "packageManager": "pnpm@11.20.0",
              "scripts": { "test": "vitest run", "build": "pnpm -r build" },
              "devDependencies": { "typescript": "^5.9.0", "vitest": "^4.1.0" }
            }"#,
        );
        write_test_file(root, "pnpm-workspace.yaml", "packages:\n  - packages/*\n");
        write_test_file(
            root,
            "packages/core/package.json",
            r#"{ "name": "@sample/core", "type": "module", "dependencies": { "zod": "^3.25.0" } }"#,
        );
        write_test_file(root, "packages/core/src/index.ts", "export const x = 1;\n");
        write_test_file(root, "important.log", "keep\n");
        write_test_file(root, "debug.log", "ignored by gitignore\n");
        write_test_file(root, "tmp/scratch.ts", "ignored dir\n");

        // Sensitive files (including .env even though !.env is in .gitignore!)
        write_test_file(root, ".env", "API_KEY=secret\n");
        write_test_file(root, ".env.local", "LOCAL=secret\n");
        write_test_file(root, ".env.example", "EXAMPLE=1\n");
        write_test_file(root, "certs/server.pem", "PEM\n");
        write_test_file(root, "certs/private.key", "KEY\n");
        write_test_file(root, "ssh/id_rsa", "SSH\n");
        write_test_file(root, "gcp/service-account-prod.json", "{}\n");

        // Default excluded noise & lockfiles
        write_test_file(root, "node_modules/pkg/index.js", "module.exports = {};\n");
        write_test_file(root, ".git/HEAD", "ref: refs/heads/main\n");
        write_test_file(root, "dist/index.js", "compiled\n");
        write_test_file(root, "pnpm-lock.yaml", "lock\n");
        write_test_file(root, "assets/logo.png", "binary\n");

        let ctx = scan_workspace_sync(root.to_str().unwrap(), None, None, false).unwrap();

        assert_eq!(
            ctx.files,
            vec![
                ".gitignore",
                "important.log",
                "package.json",
                "packages/core/package.json",
                "packages/core/src/index.ts",
                "pnpm-workspace.yaml",
            ]
        );

        for forbidden in [
            ".env",
            ".env.local",
            ".env.example",
            "server.pem",
            "private.key",
            "id_rsa",
            "service-account-prod.json",
            "debug.log",
            "tmp/scratch.ts",
            "node_modules",
            "pnpm-lock.yaml",
            "dist/index.js",
        ] {
            assert!(
                !ctx.directory_tree.contains(forbidden),
                "Leaked forbidden path `{forbidden}` into directory_tree:\n{}",
                ctx.directory_tree
            );
        }

        assert!(ctx.excluded_summary.excluded_sensitive >= 7);
        assert_eq!(ctx.tech_stack.languages, vec!["TypeScript"]);
        assert_eq!(ctx.tech_stack.module_type.as_deref(), Some("module"));
        assert_eq!(ctx.tech_stack.test_command.as_deref(), Some("pnpm test"));
        assert!(ctx.tech_stack.frameworks.contains(&"Vitest".to_string()));
        assert!(ctx.tech_stack.frameworks.contains(&"Zod".to_string()));
        let ws = ctx.tech_stack.workspace_packages.unwrap();
        assert_eq!(ws.len(), 1);
        assert_eq!(ws[0].name, "@sample/core");
        assert_eq!(ws[0].path, "packages/core");
    }

    #[test]
    fn respects_nested_gitignore_and_depth_file_limits() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_test_file(root, "src/.gitignore", "generated/\n*.gen.ts\n");
        write_test_file(root, "src/app.ts", "export const a = 1;\n");
        write_test_file(root, "src/schema.gen.ts", "ignored\n");
        write_test_file(root, "src/generated/types.ts", "ignored\n");
        write_test_file(root, "a/b/c/deep.ts", "deep\n");

        let ctx = scan_workspace_sync(root.to_str().unwrap(), Some(1), None, false).unwrap();
        assert!(ctx.files.contains(&"src/app.ts".to_string()));
        assert!(!ctx.files.contains(&"src/schema.gen.ts".to_string()));
        assert!(!ctx.files.contains(&"src/generated/types.ts".to_string()));
        assert!(!ctx.files.contains(&"a/b/c/deep.ts".to_string()));
        assert!(ctx.truncated);
    }

    #[test]
    fn sanitizes_sensitive_paths_from_git_status_and_diff() {
        let raw = " M src/index.ts\n?? .env.local\n?? certs/private.key\nA  src/scanner.rs\n";
        let cleaned = sanitize_git_output(raw, 20);
        assert!(cleaned.contains("src/index.ts"));
        assert!(cleaned.contains("src/scanner.rs"));
        assert!(!cleaned.contains(".env.local"));
        assert!(!cleaned.contains("private.key"));
    }

    #[test]
    fn scans_current_terseprompt_monorepo_fast_and_safely() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let repo_root = manifest_dir.join("..").join("..").join("..");
        let started = std::time::Instant::now();
        let ctx = scan_workspace_sync(repo_root.to_str().unwrap(), None, None, true).unwrap();
        let elapsed_ms = started.elapsed().as_millis();

        assert_eq!(ctx.root_name, "TersePrompt");
        assert!(ctx.files.iter().any(|f| f == "package.json"));
        assert!(ctx
            .files
            .iter()
            .any(|f| f == "packages/core/src/browser.ts"));
        assert!(!ctx.directory_tree.contains(".env"));
        assert!(!ctx.files.iter().any(|f| f.contains(".env")));
        assert!(!ctx.files.iter().any(|f| f.contains("target/")));
        assert!(!ctx.files.iter().any(|f| f.contains("node_modules/")));
        assert_eq!(ctx.tech_stack.module_type.as_deref(), Some("module"));
        assert_eq!(ctx.tech_stack.test_command.as_deref(), Some("pnpm test"));
        if let Some(git) = &ctx.git {
            assert!(!git.status_short.contains(".env"));
        }
        println!(
            "[Rust native scanner] TersePrompt scanned in {}ms | files={} | est_tokens={} | sensitive_blocked={}",
            elapsed_ms,
            ctx.files.len(),
            ctx.estimated_tokens,
            ctx.excluded_summary.excluded_sensitive
        );
    }
}
