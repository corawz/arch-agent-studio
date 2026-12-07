import type { RoomType, ValidationIssue, Wall } from "@arch-agent-studio/core";
import type { TraceStep } from "../model/steps.js";
import { MESSAGES, type Locale } from "./messages.js";

const WALL_LABEL: Record<Exclude<Locale, "en">, Record<Wall, string>> = {
  "zh-CN": { north: "北墙", south: "南墙", east: "东墙", west: "西墙" },
  "zh-TW": { north: "北牆", south: "南牆", east: "東牆", west: "西牆" },
};

const SIDE_LABEL: Record<Exclude<Locale, "en">, Record<Wall, string>> = {
  "zh-CN": { north: "北侧", south: "南侧", east: "东侧", west: "西侧" },
  "zh-TW": { north: "北側", south: "南側", east: "東側", west: "西側" },
};

const FIELD_LABEL: Record<Exclude<Locale, "en">, Record<string, string>> = {
  "zh-CN": {
    name: "名称",
    type: "类型",
    x: "x",
    y: "y",
    width: "宽度",
    depth: "进深",
    openings: "门窗",
  },
  "zh-TW": {
    name: "名稱",
    type: "類型",
    x: "x",
    y: "y",
    width: "寬度",
    depth: "進深",
    openings: "門窗",
  },
};

function isWall(s: string): s is Wall {
  return s === "north" || s === "south" || s === "east" || s === "west";
}

function roomTypeLabel(raw: string, locale: Exclude<Locale, "en">): string {
  const dict = MESSAGES[locale];
  const known: readonly string[] = [
    "lobby", "office", "meeting", "corridor", "stair", "atrium",
    "studio", "restroom", "utility", "courtyard", "other",
  ];
  return known.includes(raw) ? dict.roomType(raw as RoomType) : raw;
}

function localizeOpeningKind(kind: string, locale: Exclude<Locale, "en">): string {
  if (kind === "door") return locale === "zh-CN" ? "门" : "門";
  if (kind === "window") return locale === "zh-CN" ? "窗" : "窗";
  return kind;
}

function localizeFieldList(raw: string, locale: Exclude<Locale, "en">): string {
  const map = FIELD_LABEL[locale];
  return raw
    .split(",")
    .map((part) => {
      const key = part.trim();
      return map[key] ?? key;
    })
    .join("、");
}

function localizeOpeningProblems(raw: string, locale: Exclude<Locale, "en">): string {
  const cn = locale === "zh-CN";
  return raw
    .split(";")
    .map((p) => {
      const s = p.trim();
      let m = s.match(/^width ([-+]?\d+(?:\.\d+)?) m is not positive$/);
      if (m) return cn ? `宽度 ${m[1]} m 必须为正数` : `寬度 ${m[1]} m 必須為正數`;
      m = s.match(/^offset ([-+]?\d+(?:\.\d+)?) m is negative$/);
      if (m) return cn ? `偏移量 ${m[1]} m 不能为负` : `偏移量 ${m[1]} m 不能為負`;
      m = s.match(/^offset \+ width = ([-+]?\d+(?:\.\d+)?) m exceeds the wall length$/);
      if (m) return cn ? `偏移量 + 宽度 = ${m[1]} m 超出墙长` : `偏移量 + 寬度 = ${m[1]} m 超出牆長`;
      return s;
    })
    .join("；");
}

function localizeValidationTail(raw: string, locale: Exclude<Locale, "en">): string | null {
  const cn = locale === "zh-CN";
  if (raw === "validation passed") return cn ? "校验通过" : "校驗通過";
  let m = raw.match(/^validation passed with (\d+) warning\(s\)$/);
  if (m) return cn ? `校验通过（含 ${m[1]} 条提示）` : `校驗通過（含 ${m[1]} 項提示）`;
  m = raw.match(/^validation found (\d+) error\(s\)(?: and (\d+) warning\(s\))?$/);
  if (m) {
    const err = cn ? `校验发现 ${m[1]} 处错误` : `校驗發現 ${m[1]} 項錯誤`;
    if (m[2]) return cn ? `${err}、${m[2]} 条提示` : `${err}、${m[2]} 項提示`;
    return err;
  }
  return null;
}

/** Localize a single ValidationIssue.message; English returns the exact original text. */
export function localizeIssueMessage(issue: ValidationIssue, locale: Locale): string {
  if (locale === "en") return issue.message;
  const cn = locale === "zh-CN";
  const msg = issue.message;

  switch (issue.code) {
    case "ROOM_OVERLAP": {
      const m = msg.match(
        /^Rooms "(.+)" and "(.+)" overlap on floor (-?\d+): x ([-+]?\d+(?:\.\d+)?)\.\.([-+]?\d+(?:\.\d+)?), y ([-+]?\d+(?:\.\d+)?)\.\.([-+]?\d+(?:\.\d+)?) \(([-+]?\d+(?:\.\d+)?) m2\)\.$/,
      );
      if (m) {
        return cn
          ? `第 ${m[3]} 层房间「${m[1]}」与「${m[2]}」重叠：x ${m[4]}..${m[5]} m，y ${m[6]}..${m[7]} m（重叠面积 ${m[8]} m²）。`
          : `第 ${m[3]} 層房間「${m[1]}」與「${m[2]}」重疊：x ${m[4]}..${m[5]} m，y ${m[6]}..${m[7]} m（重疊面積 ${m[8]} m²）。`;
      }
      return msg;
    }

    case "OUT_OF_BOUNDS": {
      const m = msg.match(
        /^Room "(.+)" spans x ([-+]?\d+(?:\.\d+)?)\.\.([-+]?\d+(?:\.\d+)?), y ([-+]?\d+(?:\.\d+)?)\.\.([-+]?\d+(?:\.\d+)?) but the footprint is x 0\.\.([-+]?\d+(?:\.\d+)?), y 0\.\.([-+]?\d+(?:\.\d+)?) \(exceeds (.+)\)\.$/,
      );
      if (m) {
        const sides = m[8]!
          .split(",")
          .map((item) => {
            const sm = item.trim().match(/^(west|south|east|north) by ([-+]?\d+(?:\.\d+)?) m$/);
            if (!sm || !isWall(sm[1]!)) return item.trim();
            return `${SIDE_LABEL[locale][sm[1]]}${cn ? "超出" : "超出"} ${sm[2]} m`;
          })
          .join("、");
        return cn
          ? `房间「${m[1]}」范围 x ${m[2]}..${m[3]} m，y ${m[4]}..${m[5]} m 超出用地范围 x 0..${m[6]} m，y 0..${m[7]} m（${sides}）。`
          : `房間「${m[1]}」範圍 x ${m[2]}..${m[3]} m，y ${m[4]}..${m[5]} m 超出基地範圍 x 0..${m[6]} m，y 0..${m[7]} m（${sides}）。`;
      }
      return msg;
    }

    case "MIN_DIMENSION": {
      let m = msg.match(
        /^Room "(.+)" has no usable number for (.+); x, y, width and depth must be finite numbers in metres\.$/,
      );
      if (m) {
        const fields = localizeFieldList(m[2]!, locale);
        return cn
          ? `房间「${m[1]}」的 ${fields} 缺少有效数值；x、y、宽度与进深必须为有限数字（单位：米）。`
          : `房間「${m[1]}」的 ${fields} 缺少有效數值；x、y、寬度與進深必須為有限數字（單位：公尺）。`;
      }
      m = msg.match(
        /^Room "(.+)" \(([^)]+)\) has (.+) m; (dimensions must be positive and )?the minimum for this type is ([-+]?\d+(?:\.\d+)?) m\.$/,
      );
      if (m) {
        const dims = m[3]!
          .split(" and ")
          .map((part) => {
            const dm = part.trim().match(/^(width|depth) ([-+]?\d+(?:\.\d+)?)$/);
            if (!dm) return part.trim();
            const label = FIELD_LABEL[locale][dm[1]!] ?? dm[1]!;
            return `${label} ${dm[2]} m`;
          })
          .join(cn ? "、且" : "、且");
        const typeText = roomTypeLabel(m[2]!, locale);
        const posText = m[4] ? (cn ? "尺寸必须为正数，且" : "尺寸必須為正數，且") : "";
        return cn
          ? `房间「${m[1]}」（${typeText}）${dims}过小；${posText}该类型最小尺寸要求为 ${m[5]} m。`
          : `房間「${m[1]}」（${typeText}）${dims}過小；${posText}該類型最小尺寸要求為 ${m[5]} m。`;
      }
      return msg;
    }

    case "OPENING_OUT_OF_WALL": {
      let m = msg.match(
        /^Opening "(.+)" \((door|window)\) on the (north|south|east|west) wall of room "(.+)" does not fit: (.+) \(wall length ([-+]?\d+(?:\.\d+)?) m\)\.$/,
      );
      if (m && isWall(m[3]!)) {
        const kind = localizeOpeningKind(m[2]!, locale);
        const wall = WALL_LABEL[locale][m[3]];
        const problems = localizeOpeningProblems(m[5]!, locale);
        return cn
          ? `房间「${m[4]}」${wall}上的${kind}「${m[1]}」无法容纳：${problems}（墙长 ${m[6]} m）。`
          : `房間「${m[4]}」${wall}上的${kind}「${m[1]}」無法容納：${problems}（牆長 ${m[6]} m）。`;
      }
      m = msg.match(
        /^Openings "(.+)" and "(.+)" overlap on the (north|south|east|west) wall of room "(.+)" \(offsets ([-+]?\d+(?:\.\d+)?)\.\.([-+]?\d+(?:\.\d+)?) m\)\.$/,
      );
      if (m && isWall(m[3]!)) {
        const wall = WALL_LABEL[locale][m[3]];
        return cn
          ? `房间「${m[4]}」${wall}上的门窗「${m[1]}」与「${m[2]}」重叠（偏移区间 ${m[5]}..${m[6]} m）。`
          : `房間「${m[4]}」${wall}上的門窗「${m[1]}」與「${m[2]}」重疊（偏移區間 ${m[5]}..${m[6]} m）。`;
      }
      return msg;
    }

    case "DUPLICATE_ID": {
      let m = msg.match(/^Floor level (-?\d+) is defined (\d+) times\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层被重复定义了 ${m[2]} 次。`
          : `第 ${m[1]} 層被重複定義了 ${m[2]} 次。`;
      }
      m = msg.match(/^Room id "(.+)" is used (\d+) times \(floor levels (.+)\)\.$/);
      if (m) {
        return cn
          ? `房间编号「${m[1]}」被重复使用了 ${m[2]} 次（出现于楼层 ${m[3]}）。`
          : `房間編號「${m[1]}」被重複使用了 ${m[2]} 次（出現於樓層 ${m[3]}）。`;
      }
      m = msg.match(/^Room "(.+)" has duplicate opening ids: (.+)\.$/);
      if (m) {
        return cn
          ? `房间「${m[1]}」存在重复的门窗编号：${m[2]}。`
          : `房間「${m[1]}」存在重複的門窗編號：${m[2]}。`;
      }
      return msg;
    }

    case "DISCONNECTED_FLOOR_HINT": {
      const m = msg.match(
        /^Floor (-?\d+) has (\d+) separate groups of rooms; (.+) do not share a wall with the main group\.$/,
      );
      if (m) {
        const ids = m[3]!.replace(/"([^"]+)"/g, "「$1」").replace(/, /g, "、");
        return cn
          ? `第 ${m[1]} 层存在 ${m[2]} 组互不相连的房间；${ids} 未与主区域共享墙面。`
          : `第 ${m[1]} 層存在 ${m[2]} 組互不相連的房間；${ids} 未與主區域共享牆面。`;
      }
      return msg;
    }

    case "STAIR_MISSING": {
      const m = msg.match(/^Floor (-?\d+) has rooms but no stair room \(type "stair"\), so it cannot be reached from the other (\d+) storey\(s\)\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层有房间但没有楼梯间（类型 stair），其余 ${m[2]} 层上不来也下不去。`
          : `第 ${m[1]} 層有房間但沒有樓梯間（類型 stair），其餘 ${m[2]} 層上不來也下不去。`;
      }
      return msg;
    }

    case "STAIR_MISALIGNED": {
      const m = msg.match(/^No stair on floor (-?\d+) sits over a stair on floor (-?\d+); a stair has to land inside the stair below it\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层没有一部楼梯压在第 ${m[2]} 层的楼梯上方；楼梯要落在下层楼梯间里。`
          : `第 ${m[1]} 層沒有一座樓梯疊在第 ${m[2]} 層的樓梯上方；樓梯要落在下層樓梯間內。`;
      }
      return msg;
    }

    case "SINGLE_STAIR_LARGE_FLOOR": {
      let m = msg.match(/^Floor (-?\d+) has only one stair in a (\d+)-storey building; buildings over (\d+) storeys usually need two escape stairs\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层在 ${m[2]} 层的建筑里只有一部楼梯；超过 ${m[3]} 层的建筑通常需要两部疏散楼梯。`
          : `第 ${m[1]} 層在 ${m[2]} 層的建築裡只有一座樓梯；超過 ${m[3]} 層的建築通常需要兩座疏散樓梯。`;
      }
      m = msg.match(/^Floor (-?\d+) has ([\d.]+) m2 of rooms and only one stair; above about (\d+) m2 a storey usually needs two escape stairs\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层房间面积 ${m[2]} ㎡，只有一部楼梯；每层超过约 ${m[3]} ㎡ 通常需要两部疏散楼梯。`
          : `第 ${m[1]} 層房間面積 ${m[2]} ㎡，只有一座樓梯；每層超過約 ${m[3]} ㎡ 通常需要兩座疏散樓梯。`;
      }
      return msg;
    }

    case "NO_DOOR_PATH": {
      let m = msg.match(/^Floor (-?\d+) is the entry floor but no door opens to the outside, so the building cannot be entered\.$/);
      if (m) {
        return cn
          ? `第 ${m[1]} 层是入口层，但没有一扇门通向室外，进不了楼。`
          : `第 ${m[1]} 層是入口層，但沒有一扇門通往室外，進不了樓。`;
      }
      m = msg.match(/^On floor (-?\d+), (.+) cannot be reached through doors from (an outside door|a stair)\.$/);
      if (m) {
        const ids = m[2]!.replace(/"([^"]+)"/g, "「$1」").replace(/, /g, "、");
        const from = m[3] === "a stair" ? (cn ? "楼梯" : "樓梯") : (cn ? "外门" : "外門");
        return cn
          ? `第 ${m[1]} 层的 ${ids} 从${from}经过门走不到。`
          : `第 ${m[1]} 層的 ${ids} 從${from}經過門走不到。`;
      }
      return msg;
    }
  }
  return msg;
}

/** Localize a single ValidationIssue.suggestion; English returns the exact original text. */
export function localizeIssueSuggestion(issue: ValidationIssue, locale: Locale): string {
  if (locale === "en") return issue.suggestion;
  const cn = locale === "zh-CN";
  const sug = issue.suggestion;

  switch (issue.code) {
    case "ROOM_OVERLAP": {
      const m = sug.match(
        /^modify_room: move or shrink one of them by at least ([-+]?\d+(?:\.\d+)?) m so they only share a wall\.$/,
      );
      if (m) {
        return cn
          ? `modify_room：将其中一个房间移动或缩小至少 ${m[1]} m，使两者仅共享墙面。`
          : `modify_room：將其中一間房間移動或縮小至少 ${m[1]} m，使兩者僅共享牆面。`;
      }
      return sug;
    }

    case "OUT_OF_BOUNDS": {
      const m = sug.match(
        /^modify_room: move or shrink "(.+)" so that x >= 0, y >= 0, x \+ width <= ([-+]?\d+(?:\.\d+)?), y \+ depth <= ([-+]?\d+(?:\.\d+)?)\.$/,
      );
      if (m) {
        return cn
          ? `modify_room：移动或缩小「${m[1]}」，使 x ≥ 0、y ≥ 0、x + 宽度 ≤ ${m[2]} m、y + 进深 ≤ ${m[3]} m。`
          : `modify_room：移動或縮小「${m[1]}」，使 x ≥ 0、y ≥ 0、x + 寬度 ≤ ${m[2]} m、y + 進深 ≤ ${m[3]} m。`;
      }
      return sug;
    }

    case "MIN_DIMENSION": {
      let m = sug.match(/^modify_room: set (.+) of "(.+)" to real numbers\.$/);
      if (m) {
        const fields = localizeFieldList(m[1]!, locale);
        return cn
          ? `modify_room：将「${m[2]}」的 ${fields} 设置为有效数字。`
          : `modify_room：將「${m[2]}」的 ${fields} 設定為有效數字。`;
      }
      m = sug.match(/^modify_room: set width and depth of "(.+)" to at least ([-+]?\d+(?:\.\d+)?) m\.$/);
      if (m) {
        return cn
          ? `modify_room：将「${m[1]}」的宽度和进深调整至至少 ${m[2]} m。`
          : `modify_room：將「${m[1]}」的寬度和進深調整至至少 ${m[2]} m。`;
      }
      return sug;
    }

    case "OPENING_OUT_OF_WALL": {
      let m = sug.match(
        /^modify_room: resend openings for "(.+)" with 0 <= offset and offset \+ width <= ([-+]?\d+(?:\.\d+)?) on the (north|south|east|west) wall\.$/,
      );
      if (m && isWall(m[3]!)) {
        const wall = WALL_LABEL[locale][m[3]];
        return cn
          ? `modify_room：重新提交「${m[1]}」的门窗列表，确保${wall}上满足 0 ≤ 偏移量 且 偏移量 + 宽度 ≤ ${m[2]} m。`
          : `modify_room：重新提交「${m[1]}」的門窗列表，確保${wall}上滿足 0 ≤ 偏移量 且 偏移量 + 寬度 ≤ ${m[2]} m。`;
      }
      m = sug.match(
        /^modify_room: resend openings for "(.+)" so the two do not share any stretch of the (north|south|east|west) wall\.$/,
      );
      if (m && isWall(m[2]!)) {
        const wall = WALL_LABEL[locale][m[2]];
        return cn
          ? `modify_room：重新提交「${m[1]}」的门窗列表，避免两个门窗在${wall}上重叠。`
          : `modify_room：重新提交「${m[1]}」的門窗列表，避免兩個門窗在${wall}上重疊。`;
      }
      return sug;
    }

    case "DUPLICATE_ID": {
      if (sug === "Keep one floor per level; merge the rooms into a single floor entry.") {
        return cn
          ? "每个楼层仅保留一条定义，将房间合并到同一个楼层条目中。"
          : "每個樓層僅保留一條定義，將房間合併到同一個樓層條目中。";
      }
      if (sug === "Room ids must be unique across the whole building; delete or recreate the extra room with a new id.") {
        return cn
          ? "全楼房间编号必须唯一；请删除多余房间或使用新编号重新创建。"
          : "全樓房間編號必須唯一；請刪除多餘房間或使用新編號重新建立。";
      }
      if (sug === "Give every opening in a room its own id (modify_room with a corrected openings array).") {
        return cn
          ? "为房间内每个门窗分配唯一编号（调用 modify_room 提交修正后的门窗数组）。"
          : "為房間內每個門窗分配唯一編號（呼叫 modify_room 提交修正後的門窗陣列）。";
      }
      return sug;
    }

    case "DISCONNECTED_FLOOR_HINT": {
      if (sug.startsWith("Hint only (does not block):")) {
        return cn
          ? "仅作提示（不阻断校验）：若需房间相互连通，可添加走廊或移动房间使其相邻接。"
          : "僅作提示（不阻斷校驗）：若需房間相互連通，可新增走廊或移動房間使其相鄰接。";
      }
      return sug;
    }

    case "STAIR_MISSING": {
      const m = sug.match(/^add_room: put a room of type "stair" on floor (-?\d+), stacked over the stair of the floor below or above\.$/);
      if (m) {
        return cn
          ? `add_room：在第 ${m[1]} 层加一个类型为 stair 的房间，和上下层的楼梯间对齐叠放。`
          : `add_room：在第 ${m[1]} 層加一個類型為 stair 的房間，與上下層的樓梯間對齊疊放。`;
      }
      return sug;
    }

    case "STAIR_MISALIGNED": {
      const m = sug.match(/^modify_room: move a stair on floor (-?\d+) so its rectangle overlaps one on floor (-?\d+) \(same x\/y is simplest\)\.$/);
      if (m) {
        return cn
          ? `modify_room：移动第 ${m[1]} 层的楼梯，让它和第 ${m[2]} 层的楼梯有重叠（x/y 相同最简单）。`
          : `modify_room：移動第 ${m[1]} 層的樓梯，讓它與第 ${m[2]} 層的樓梯有重疊（x/y 相同最簡單）。`;
      }
      return sug;
    }

    case "SINGLE_STAIR_LARGE_FLOOR": {
      if (sug.startsWith("Hint only (not a code check):")) {
        return cn
          ? "仅作提示（不是规范校核）：每层再加一部楼梯，最好离第一部远一些；或以当地消防规范为准。"
          : "僅作提示（不是規範校核）：每層再加一座樓梯，最好離第一座遠一些；或以當地消防規範為準。";
      }
      return sug;
    }

    case "NO_DOOR_PATH": {
      if (sug.startsWith("modify_room: add a door on an outer wall")) {
        return cn
          ? "modify_room：在大堂或入口房间的外墙（背后没有房间的墙）上开一扇门。"
          : "modify_room：在大廳或入口房間的外牆（背後沒有房間的牆）上開一扇門。";
      }
      if (sug.startsWith("modify_room: add a door between each of these rooms")) {
        return cn
          ? "modify_room：给这些房间各开一扇门，通向能走到的房间或走廊（共用墙任一侧开门即可）。"
          : "modify_room：給這些房間各開一扇門，通往走得到的房間或走廊（共用牆任一側開門即可）。";
      }
      return sug;
    }
  }
  return sug;
}

/** Localize known core ArchError messages used in refused trace steps. */
export function localizeCoreErrorMessage(message: string, locale: Locale): string {
  if (locale === "en") return message;
  const cn = locale === "zh-CN";

  let m = message.match(/^Room id "(.+)" already exists \(or is repeated in this batch\)\. Nothing was added\.$/);
  if (m) {
    return cn
      ? `房间编号「${m[1]}」已存在（或在本次批量添加中重复），未执行任何更改。`
      : `房間編號「${m[1]}」已存在（或在本次批次新增中重複），未執行任何變更。`;
  }
  m = message.match(/^Floor level (-?\d+) does not exist \(existing levels: (.+)\)\.$/);
  if (m) {
    return cn
      ? `第 ${m[1]} 层不存在（已有楼层：${m[2]}）。`
      : `第 ${m[1]} 層不存在（已有樓層：${m[2]}）。`;
  }
  m = message.match(/^Room "(.+)" is not on floor (-?\d+)(?: \(it is on floor (-?\d+)\))?\.$/);
  if (m) {
    const extra = m[3] !== undefined ? (cn ? `（它位于第 ${m[3]} 层）` : `（它位於第 ${m[3]} 層）`) : "";
    return cn
      ? `第 ${m[2]} 层未找到房间「${m[1]}」${extra}。`
      : `第 ${m[2]} 層未找到房間「${m[1]}」${extra}。`;
  }
  if (message === "There is no building yet.") {
    return cn ? "当前尚未创建建筑模型。" : "目前尚未建立建築模型。";
  }
  if (message === "patch is empty.") {
    return cn ? "修改参数（patch）不能为空。" : "修改參數（patch）不能為空。";
  }
  m = message.match(/^Invalid arguments for ([a-z_]+): (.+)$/);
  if (m) {
    return cn ? `工具 ${m[1]} 参数无效：${m[2]}` : `工具 ${m[1]} 參數無效：${m[2]}`;
  }
  return message;
}

/** Localize TraceStep.summary; English returns the exact original string. */
export function localizeStepSummary(step: TraceStep, locale: Locale): string {
  if (locale === "en") return step.summary;
  const cn = locale === "zh-CN";
  const raw = step.summary;

  // Handle "<tool> failed: <reason>"
  const failMatch = raw.match(/^([a-z_]+) failed: (.+)$/);
  if (failMatch) {
    const reason = localizeCoreErrorMessage(failMatch[2]!, locale);
    return cn ? `${failMatch[1]} 调用失败：${reason}` : `${failMatch[1]} 呼叫失敗：${reason}`;
  }

  // Split optional "; validation ..." suffix
  let main = raw;
  let tail = "";
  const sep = raw.lastIndexOf("; validation ");
  if (sep !== -1) {
    const tailText = localizeValidationTail(raw.slice(sep + 2), locale);
    if (tailText) {
      main = raw.slice(0, sep);
      tail = `；${tailText}`;
    }
  }

  let m = main.match(/^Created building "(.+)" ([-+]?\d+(?:\.\d+)?) x ([-+]?\d+(?:\.\d+)?) m with (\d+) floor\(s\)$/);
  if (m) {
    return (cn
      ? `创建建筑「${m[1]}」（${m[2]} × ${m[3]} m，共 ${m[4]} 层）`
      : `建立建築「${m[1]}」（${m[2]} × ${m[3]} m，共 ${m[4]} 層）`) + tail;
  }

  m = main.match(/^(Added|Updated) floor (-?\d+) "(.+)"$/);
  if (m) {
    const verb = m[1] === "Added" ? (cn ? "新增" : "新增") : (cn ? "更新" : "更新");
    return `${verb}${cn ? `第 ${m[2]} 层` : `第 ${m[2]} 層`}「${m[3]}」${tail}`;
  }

  m = main.match(/^Added room "(.+)" to floor (-?\d+)$/);
  if (m) {
    return (cn
      ? `在第 ${m[2]} 层添加房间「${m[1]}」`
      : `在第 ${m[2]} 層新增房間「${m[1]}」`) + tail;
  }

  m = main.match(/^Added (\d+) room\(s\) to floor (-?\d+)$/);
  if (m) {
    return (cn
      ? `在第 ${m[2]} 层批量添加 ${m[1]} 个房间`
      : `在第 ${m[2]} 層批次新增 ${m[1]} 間房間`) + tail;
  }

  m = main.match(/^Modified room "(.+)" on floor (-?\d+) \((.+)\)$/);
  if (m) {
    const fields = localizeFieldList(m[3]!, locale);
    return (cn
      ? `修改第 ${m[2]} 层房间「${m[1]}」（调整 ${fields}）`
      : `修改第 ${m[2]} 層房間「${m[1]}」（調整 ${fields}）`) + tail;
  }

  m = main.match(/^Deleted room "(.+)" from floor (-?\d+)$/);
  if (m) {
    return (cn
      ? `删除第 ${m[2]} 层房间「${m[1]}」`
      : `刪除第 ${m[2]} 層房間「${m[1]}」`) + tail;
  }

  m = main.match(/^Validated layout: (.+)$/);
  if (m) {
    const val = localizeValidationTail(m[1]!, locale);
    if (val) return (cn ? `执行几何校验：${val}` : `執行幾何校驗：${val}`);
  }

  if (main === "Read scene state") {
    return cn ? "读取当前场景状态" : "讀取目前場景狀態";
  }

  m = main.match(/^Exported (json|replay|gltf) to a file \((\d+) bytes\)$/);
  if (m) {
    const fmt = m[1]!.toUpperCase();
    return cn ? `导出 ${fmt} 文件（${m[2]} 字节）` : `匯出 ${fmt} 檔案（${m[2]} 位元組）`;
  }
  m = main.match(/^Exported (json|replay|gltf) inline$/);
  if (m) {
    const fmt = m[1]!.toUpperCase();
    return cn ? `内联导出 ${fmt}` : `內聯匯出 ${fmt}`;
  }

  if (main === "Preview not running") {
    return cn ? "预览服务未运行" : "預覽服務未執行";
  }
  m = main.match(/^Preview at (.+)$/);
  if (m) {
    return cn ? `预览服务运行于 ${m[1]}` : `預覽服務執行於 ${m[1]}`;
  }

  return raw;
}

/** Localize a step's display line (handling refused steps with error.message). */
export function localizeStepDisplay(step: TraceStep, locale: Locale): string {
  if (step.ok) return localizeStepSummary(step, locale);
  if (locale === "en") return step.error?.message ?? step.summary;
  if (step.error?.message) return localizeCoreErrorMessage(step.error.message, locale);
  return localizeStepSummary(step, locale);
}
