/// Pure DPI-aware physical pixel geometry helpers for positioning and clamping
/// the floating `orb` and `main` Spotlight windows across single & multi-monitor setups.

pub const ORB_LOGICAL_SIZE: f64 = 68.0;
pub const SPOTLIGHT_CARD_LOGICAL_WIDTH: f64 = 640.0;
pub const SPOTLIGHT_HORIZONTAL_GUTTER: f64 = 20.0;
pub const SPOTLIGHT_WINDOW_LOGICAL_WIDTH: f64 =
    SPOTLIGHT_CARD_LOGICAL_WIDTH + SPOTLIGHT_HORIZONTAL_GUTTER * 2.0; // 680.0
pub const SPOTLIGHT_MIN_WINDOW_HEIGHT: f64 = 206.0;
pub const SPOTLIGHT_DEFAULT_WINDOW_HEIGHT: f64 = 250.0;
pub const SPOTLIGHT_MAX_WINDOW_HEIGHT: f64 = 618.0; // 580px card + 38px vertical gutter

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkAreaRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorGeometry {
    pub work_area: WorkAreaRect,
    pub scale_factor: f64,
}

impl WorkAreaRect {
    pub fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x
            && px < self.x.saturating_add(self.width)
            && py >= self.y
            && py < self.y.saturating_add(self.height)
    }

    pub fn distance_sq_to_point(self, px: i32, py: i32) -> i64 {
        let max_x = self.x.saturating_add(self.width.max(1) - 1);
        let max_y = self.y.saturating_add(self.height.max(1) - 1);
        let clamped_x = px.clamp(self.x, max_x);
        let clamped_y = py.clamp(self.y, max_y);
        let dx = i64::from(px) - i64::from(clamped_x);
        let dy = i64::from(py) - i64::from(clamped_y);
        dx * dx + dy * dy
    }
}

pub fn logical_to_physical(logical: f64, scale_factor: f64) -> i32 {
    let safe_scale = if scale_factor.is_finite() && scale_factor > 0.25 {
        scale_factor
    } else {
        1.0
    };
    (logical * safe_scale).round().max(1.0) as i32
}

/// Finds the monitor whose work area contains `(px, py)`, falling back to the nearest monitor.
pub fn find_monitor_for_point(
    px: i32,
    py: i32,
    monitors: &[MonitorGeometry],
) -> Option<MonitorGeometry> {
    if monitors.is_empty() {
        return None;
    }
    if let Some(exact) = monitors
        .iter()
        .copied()
        .find(|m| m.work_area.contains_point(px, py))
    {
        return Some(exact);
    }
    monitors
        .iter()
        .copied()
        .min_by_key(|m| m.work_area.distance_sq_to_point(px, py))
}

/// Default first-run dock position for the floating orb: right-bottom safe area of primary monitor.
pub fn default_orb_position(primary: MonitorGeometry) -> (i32, i32) {
    let orb_phys = logical_to_physical(ORB_LOGICAL_SIZE, primary.scale_factor);
    let right_margin = logical_to_physical(22.0, primary.scale_factor);
    let bottom_margin = logical_to_physical(92.0, primary.scale_factor);

    let area = primary.work_area;
    let max_x = area.x.saturating_add((area.width - orb_phys).max(0));
    let max_y = area.y.saturating_add((area.height - orb_phys).max(0));

    let x = (area.x + area.width - orb_phys - right_margin).clamp(area.x, max_x);
    let y = (area.y + area.height - orb_phys - bottom_margin).clamp(area.y, max_y);
    (x, y)
}

/// Clamps a saved or dragged orb physical position inside the owning (or nearest) monitor work area
/// so the orb can never be stranded off-screen after monitor layout or DPI changes.
pub fn clamp_orb_position(
    x: i32,
    y: i32,
    orb_phys_size: i32,
    monitors: &[MonitorGeometry],
) -> (i32, i32) {
    let Some(target) = find_monitor_for_point(
        x.saturating_add(orb_phys_size / 2),
        y.saturating_add(orb_phys_size / 2),
        monitors,
    ) else {
        return (x.max(0), y.max(0));
    };

    let area = target.work_area;
    let clamped_size = logical_to_physical(ORB_LOGICAL_SIZE, target.scale_factor).max(orb_phys_size);
    let max_x = area.x.saturating_add((area.width - clamped_size).max(0));
    let max_y = area.y.saturating_add((area.height - clamped_size).max(0));

    (x.clamp(area.x, max_x), y.clamp(area.y, max_y))
}

/// Clamps a previously saved or dragged Spotlight `main` physical position inside the owning
/// (or nearest) monitor work area so reopening restores the exact last closed position while
/// preventing off-screen placement after monitor layout or DPI changes.
pub fn clamp_spotlight_position(
    x: i32,
    y: i32,
    panel_logical_width: f64,
    panel_logical_height: f64,
    monitors: &[MonitorGeometry],
) -> (i32, i32) {
    let fallback_w = logical_to_physical(panel_logical_width, 1.0);
    let fallback_h = logical_to_physical(panel_logical_height, 1.0);
    let Some(target) = find_monitor_for_point(
        x.saturating_add(fallback_w / 2),
        y.saturating_add(fallback_h / 2),
        monitors,
    ) else {
        return (x.max(0), y.max(0));
    };

    let area = target.work_area;
    let phys_w = logical_to_physical(panel_logical_width, target.scale_factor);
    let phys_h = logical_to_physical(panel_logical_height, target.scale_factor);
    let max_x = area.x.saturating_add((area.width - phys_w).max(0));
    let max_y = area.y.saturating_add((area.height - phys_h).max(0));

    (x.clamp(area.x, max_x), y.clamp(area.y, max_y))
}

/// Computes the Spotlight `main` window physical position:
/// horizontally centered on `target.work_area`, vertically ~18% down from top,
/// and clamped so the full panel stays visible at 100% / 125% / 150% DPI.
pub fn compute_spotlight_position(
    target: MonitorGeometry,
    panel_logical_width: f64,
    panel_logical_height: f64,
) -> (i32, i32) {
    let area = target.work_area;
    let phys_w = logical_to_physical(panel_logical_width, target.scale_factor);
    let phys_h = logical_to_physical(panel_logical_height, target.scale_factor);

    let max_x = area.x.saturating_add((area.width - phys_w).max(0));
    let max_y = area.y.saturating_add((area.height - phys_h).max(0));

    let ideal_x = area.x + ((area.width - phys_w) / 2).max(0);
    let ideal_y = area.y + ((f64::from(area.height) * 0.18).round() as i32);

    (ideal_x.clamp(area.x, max_x), ideal_y.clamp(area.y, max_y))
}

/// Clamps Spotlight logical height within `[MIN, MAX]` AND within the target monitor's logical work area.
pub fn clamp_spotlight_logical_height(requested_logical_height: f64, target: MonitorGeometry) -> f64 {
    let scale = if target.scale_factor.is_finite() && target.scale_factor > 0.25 {
        target.scale_factor
    } else {
        1.0
    };
    let max_fit_logical = (f64::from(target.work_area.height) / scale - 16.0)
        .max(SPOTLIGHT_MIN_WINDOW_HEIGHT);
    let upper = SPOTLIGHT_MAX_WINDOW_HEIGHT.min(max_fit_logical);
    requested_logical_height
        .clamp(SPOTLIGHT_MIN_WINDOW_HEIGHT, upper)
        .round()
}

/// Adjusts vertical physical `y` if resizing a visible Spotlight panel downward would clip below the monitor bottom.
pub fn clamp_spotlight_y_after_resize(
    current_y: i32,
    panel_logical_height: f64,
    target: MonitorGeometry,
) -> i32 {
    let area = target.work_area;
    let phys_h = logical_to_physical(panel_logical_height, target.scale_factor);
    let max_y = area.y.saturating_add((area.height - phys_h).max(0));
    current_y.clamp(area.y, max_y)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primary_1080p(scale: f64) -> MonitorGeometry {
        MonitorGeometry {
            work_area: WorkAreaRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1040, // 1080 minus 40px Windows taskbar
            },
            scale_factor: scale,
        }
    }

    #[test]
    fn default_orb_docks_safely_in_right_bottom_across_dpi_scales() {
        for scale in [1.0, 1.25, 1.5] {
            let mon = primary_1080p(scale);
            let orb_phys = logical_to_physical(ORB_LOGICAL_SIZE, scale);
            let (x, y) = default_orb_position(mon);

            assert!(x >= mon.work_area.x);
            assert!(y >= mon.work_area.y);
            assert!(x + orb_phys <= mon.work_area.x + mon.work_area.width);
            assert!(y + orb_phys <= mon.work_area.y + mon.work_area.height);
            // Docked on right half, lower half
            assert!(x > mon.work_area.width / 2);
            assert!(y > mon.work_area.height / 2);
        }
    }

    #[test]
    fn clamps_orb_safely_for_out_of_bounds_and_unplugged_monitor() {
        let primary = primary_1080p(1.25);
        let orb_phys = logical_to_physical(ORB_LOGICAL_SIZE, 1.25); // 85px

        // Unplugged right-side monitor saved at x=2800 -> pulled into primary right edge
        let (cx, cy) = clamp_orb_position(2800, 1500, orb_phys, &[primary]);
        assert_eq!(cx, 1920 - orb_phys);
        assert_eq!(cy, 1040 - orb_phys);

        // Negative off-screen overflow -> clamped to (0, 0)
        let (nx, ny) = clamp_orb_position(-300, -120, orb_phys, &[primary]);
        assert_eq!((nx, ny), (0, 0));
    }

    #[test]
    fn preserves_valid_position_on_left_secondary_monitor() {
        let left_monitor = MonitorGeometry {
            work_area: WorkAreaRect {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1040,
            },
            scale_factor: 1.0,
        };
        let primary = primary_1080p(1.0);
        let monitors = [primary, left_monitor];

        let (x, y) = clamp_orb_position(-400, 320, 68, &monitors);
        assert_eq!((x, y), (-400, 320));
    }

    #[test]
    fn positions_spotlight_centered_near_top_and_prevents_150_dpi_bottom_clipping() {
        let mon_150 = primary_1080p(1.5);
        let (x, y) = compute_spotlight_position(mon_150, SPOTLIGHT_WINDOW_LOGICAL_WIDTH, 240.0);
        let phys_w = logical_to_physical(SPOTLIGHT_WINDOW_LOGICAL_WIDTH, 1.5);
        assert_eq!(x, (1920 - phys_w) / 2);
        assert!((y - 187).abs() <= 2);

        // Expanding to max height at 150% DPI (~693 logical work height) must stay inside work_area
        let clamped_h = clamp_spotlight_logical_height(608.0, mon_150);
        let phys_h = logical_to_physical(clamped_h, 1.5);
        let safe_y = clamp_spotlight_y_after_resize(y, clamped_h, mon_150);
        assert!(safe_y >= mon_150.work_area.y);
        assert!(safe_y + phys_h <= mon_150.work_area.y + mon_150.work_area.height);
    }

    #[test]
    fn preserves_dragged_spotlight_position_and_clamps_unplugged_monitor() {
        let primary = primary_1080p(1.25);
        let left_mon = MonitorGeometry {
            work_area: WorkAreaRect {
                x: -1920,
                y: 0,
                width: 1920,
                height: 1040,
            },
            scale_factor: 1.0,
        };

        // Dragged position inside primary monitor is restored verbatim
        let restored = clamp_spotlight_position(
            180,
            320,
            SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
            250.0,
            &[primary],
        );
        assert_eq!(restored, (180, 320));

        // Dragged position on left secondary monitor is restored verbatim
        let restored_left = clamp_spotlight_position(
            -1200,
            210,
            SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
            250.0,
            &[primary, left_mon],
        );
        assert_eq!(restored_left, (-1200, 210));

        // After unplugging a right monitor, position at x=2500 is clamped safely onto primary
        let clamped = clamp_spotlight_position(
            2500,
            950,
            SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
            250.0,
            &[primary],
        );
        let phys_w = logical_to_physical(SPOTLIGHT_WINDOW_LOGICAL_WIDTH, 1.25);
        let phys_h = logical_to_physical(250.0, 1.25);
        assert_eq!(clamped, (1920 - phys_w, 1040 - phys_h));
    }
}
