from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Dict, List, Literal, Optional, Sequence
import re
import base64

import chess
import chess.pgn
import chess.svg
import streamlit as st

try:
    from streamlit_autorefresh import st_autorefresh

    HAS_AUTOREFRESH = True
except ImportError:
    HAS_AUTOREFRESH = False


PlayerColor = Literal["w", "b"]
Winner = Literal["w", "b", "draw"]

PROMOTION_MAP: Dict[str, int] = {
    "q": chess.QUEEN,
    "r": chess.ROOK,
    "b": chess.BISHOP,
    "n": chess.KNIGHT,
}

PIECE_TO_LETTER: Dict[int, str] = {
    chess.PAWN: "P",
    chess.KNIGHT: "N",
    chess.BISHOP: "B",
    chess.ROOK: "R",
    chess.QUEEN: "Q",
    chess.KING: "K",
}

PIECE_UNICODE: Dict[str, str] = {
    "P": "♙",
    "N": "♘",
    "B": "♗",
    "R": "♖",
    "Q": "♕",
    "K": "♔",
    "p": "♟",
    "n": "♞",
    "b": "♝",
    "r": "♜",
    "q": "♛",
    "k": "♚",
}


@dataclass(frozen=True)
class MoveHistoryEntry:
    index: int
    color: PlayerColor
    from_square: str
    to_square: str
    san: str
    uci: str
    piece: str
    captured: Optional[str]
    promotion: Optional[str]


@dataclass(frozen=True)
class GameStatus:
    in_check: bool
    is_checkmate: bool
    is_stalemate: bool
    is_draw: bool
    is_game_over: bool
    reason: Optional[Literal["checkmate", "stalemate", "draw", "resignation"]]


class ChessGame:
    def __init__(self) -> None:
        self.board: chess.Board = chess.Board()
        self.resigned_by: Optional[PlayerColor] = None
        self.winner: Optional[Winner] = None
        self.move_history: List[MoveHistoryEntry] = []
        self.captured_pieces: Dict[PlayerColor, List[str]] = {"w": [], "b": []}
        self.last_move: Optional[chess.Move] = None
        self.pgn: str = ""
        self._sync_state()

    @property
    def fen(self) -> str:
        return self.board.fen()

    @property
    def turn(self) -> PlayerColor:
        return "w" if self.board.turn == chess.WHITE else "b"

    def status(self) -> GameStatus:
        if self.resigned_by is not None:
            return GameStatus(
                in_check=self.board.is_check(),
                is_checkmate=False,
                is_stalemate=False,
                is_draw=False,
                is_game_over=True,
                reason="resignation",
            )

        is_checkmate = self.board.is_checkmate()
        is_stalemate = self.board.is_stalemate()
        is_draw = self.board.is_insufficient_material() or self.board.can_claim_draw() or self.board.is_fivefold_repetition() or self.board.is_seventyfive_moves() or self.board.is_stalemate()

        reason: Optional[Literal["checkmate", "stalemate", "draw", "resignation"]] = None
        if is_checkmate:
            reason = "checkmate"
        elif is_stalemate:
            reason = "stalemate"
        elif is_draw:
            reason = "draw"

        return GameStatus(
            in_check=self.board.is_check(),
            is_checkmate=is_checkmate,
            is_stalemate=is_stalemate,
            is_draw=is_draw,
            is_game_over=self.board.is_game_over(claim_draw=True),
            reason=reason,
        )

    def reset(self) -> None:
        self.board.reset()
        self.resigned_by = None
        self.winner = None
        self.last_move = None
        self._sync_state()

    def resign(self, color: PlayerColor) -> None:
        if self.status().is_game_over:
            return
        self.resigned_by = color
        self.winner = "b" if color == "w" else "w"

    def undo(self) -> bool:
        if len(self.board.move_stack) == 0:
            return False
        self.board.pop()
        self.resigned_by = None
        self._sync_state()
        return True

    def legal_targets(self, source_square: str) -> List[str]:
        try:
            from_idx = chess.parse_square(source_square)
        except ValueError:
            return []

        targets: List[str] = []
        for move in self.board.legal_moves:
            if move.from_square == from_idx:
                targets.append(chess.square_name(move.to_square))
        return sorted(targets)

    def make_move(self, source_square: str, target_square: str, promotion: str = "q") -> bool:
        if self.status().is_game_over:
            return False

        try:
            from_idx = chess.parse_square(source_square)
            to_idx = chess.parse_square(target_square)
        except ValueError:
            return False

        piece = self.board.piece_at(from_idx)
        is_promotion_move = (
            piece is not None
            and piece.piece_type == chess.PAWN
            and chess.square_rank(to_idx) in (0, 7)
        )

        promo_piece = PROMOTION_MAP.get(promotion.lower(), chess.QUEEN) if is_promotion_move else None
        move = chess.Move(from_square=from_idx, to_square=to_idx, promotion=promo_piece)

        if move not in self.board.legal_moves:
            return False

        self.board.push(move)
        self.last_move = move
        self._sync_state()
        return True

    def _sync_state(self) -> None:
        self.move_history = self._build_move_history()
        self.captured_pieces = self._build_captured_pieces()
        self.pgn = self._build_pgn()

        if self.resigned_by is not None:
            self.winner = "b" if self.resigned_by == "w" else "w"
            return

        if self.board.is_checkmate():
            self.winner = "b" if self.board.turn == chess.WHITE else "w"
            return

        if self.board.is_game_over(claim_draw=True):
            self.winner = "draw"
            return

        self.winner = None

    def _build_move_history(self) -> List[MoveHistoryEntry]:
        temp_board = chess.Board()
        history: List[MoveHistoryEntry] = []

        for index, move in enumerate(self.board.move_stack, start=1):
            mover_color: PlayerColor = "w" if temp_board.turn == chess.WHITE else "b"
            moving_piece = temp_board.piece_at(move.from_square)
            piece_letter = PIECE_TO_LETTER.get(moving_piece.piece_type, "?") if moving_piece else "?"

            captured_piece: Optional[str] = None
            if temp_board.is_capture(move):
                if temp_board.is_en_passant(move):
                    captured_piece = PIECE_TO_LETTER[chess.PAWN]
                else:
                    target_piece = temp_board.piece_at(move.to_square)
                    if target_piece is not None:
                        captured_piece = PIECE_TO_LETTER[target_piece.piece_type]

            san = temp_board.san(move)
            promotion_letter: Optional[str] = None
            if move.promotion is not None:
                promotion_letter = PIECE_TO_LETTER.get(move.promotion)

            history.append(
                MoveHistoryEntry(
                    index=index,
                    color=mover_color,
                    from_square=chess.square_name(move.from_square),
                    to_square=chess.square_name(move.to_square),
                    san=san,
                    uci=move.uci(),
                    piece=piece_letter,
                    captured=captured_piece,
                    promotion=promotion_letter,
                )
            )
            temp_board.push(move)

        return history

    def _build_captured_pieces(self) -> Dict[PlayerColor, List[str]]:
        captures: Dict[PlayerColor, List[str]] = {"w": [], "b": []}
        temp_board = chess.Board()

        for move in self.board.move_stack:
            mover_color: PlayerColor = "w" if temp_board.turn == chess.WHITE else "b"
            if temp_board.is_capture(move):
                if temp_board.is_en_passant(move):
                    captures[mover_color].append(PIECE_TO_LETTER[chess.PAWN])
                else:
                    captured_piece = temp_board.piece_at(move.to_square)
                    if captured_piece is not None:
                        captures[mover_color].append(PIECE_TO_LETTER[captured_piece.piece_type])
            temp_board.push(move)

        return captures

    def _build_pgn(self) -> str:
        game = chess.pgn.Game()
        node = game
        for move in self.board.move_stack:
            node = node.add_variation(move)
        exporter = chess.pgn.StringExporter(headers=False, variations=False, comments=False)
        return game.accept(exporter)


def init_session_state() -> None:
    if "game" not in st.session_state:
        st.session_state.game = ChessGame()
    if "white_time_seconds" not in st.session_state:
        st.session_state.white_time_seconds = 10 * 60
    if "black_time_seconds" not in st.session_state:
        st.session_state.black_time_seconds = 10 * 60
    if "last_tick" not in st.session_state:
        st.session_state.last_tick = time.time()
    if "promotion_choice" not in st.session_state:
        st.session_state.promotion_choice = "q"
    if "selected_square" not in st.session_state:
        st.session_state.selected_square = None
    if "initial_minutes" not in st.session_state:
        st.session_state.initial_minutes = 10
    if "increment_seconds" not in st.session_state:
        st.session_state.increment_seconds = 0
    if "board_orientation" not in st.session_state:
        st.session_state.board_orientation = "white"


def format_clock(total_seconds: float) -> str:
    clamped = max(0, int(total_seconds))
    minutes = clamped // 60
    seconds = clamped % 60
    return f"{minutes:02d}:{seconds:02d}"


def to_board_seconds(minutes: int) -> float:
    return float(max(1, minutes) * 60)


def square_has_current_player_piece(game: ChessGame, square_name: str) -> bool:
    square = chess.parse_square(square_name)
    piece = game.board.piece_at(square)
    if piece is None:
        return False
    return piece.color == game.board.turn


def apply_increment(moving_color: PlayerColor) -> None:
    increment = float(st.session_state.increment_seconds)
    if increment <= 0:
        return

    if moving_color == "w":
        st.session_state.white_time_seconds += increment
    else:
        st.session_state.black_time_seconds += increment


def ordered_squares(orientation: str) -> Sequence[str]:
    files = list("abcdefgh")
    ranks = list(range(8, 0, -1))

    if orientation == "black":
        files = list(reversed(files))
        ranks = list(range(1, 9))

    return [f"{file_name}{rank}" for rank in ranks for file_name in files]


def piece_symbol_for_square(game: ChessGame, square_name: str) -> str:
    piece = game.board.piece_at(chess.parse_square(square_name))
    if piece is None:
        return ""
    return PIECE_UNICODE[piece.symbol()]


def is_valid_square_name(value: str) -> bool:
    return bool(re.fullmatch(r"[a-h][1-8]", value))


def sync_clock(game: ChessGame) -> None:
    now = time.time()
    elapsed = max(0.0, now - st.session_state.last_tick)
    st.session_state.last_tick = now

    if game.status().is_game_over:
        return

    if game.turn == "w":
        st.session_state.white_time_seconds = max(0.0, st.session_state.white_time_seconds - elapsed)
        if st.session_state.white_time_seconds <= 0:
            game.resign("w")
    else:
        st.session_state.black_time_seconds = max(0.0, st.session_state.black_time_seconds - elapsed)
        if st.session_state.black_time_seconds <= 0:
            game.resign("b")


def handle_square_click(game: ChessGame, clicked_square: str) -> None:
    if game.status().is_game_over:
        return

    selected_square: Optional[str] = st.session_state.selected_square

    if selected_square is None:
        if square_has_current_player_piece(game, clicked_square):
            st.session_state.selected_square = clicked_square
        return

    if clicked_square == selected_square:
        st.session_state.selected_square = None
        return

    moving_color = game.turn
    move_ok = game.make_move(
        selected_square,
        clicked_square,
        promotion=st.session_state.promotion_choice,
    )

    if move_ok:
        apply_increment(moving_color)
        st.session_state.selected_square = None
        st.session_state.last_tick = time.time()
        return

    if square_has_current_player_piece(game, clicked_square):
        st.session_state.selected_square = clicked_square
        return

    st.session_state.selected_square = None


def get_piece_style(piece: chess.Piece) -> str:
    """Generate the CSS rule for a specific piece image."""
    svg_data = chess.svg.piece(piece, size=45)
    b64_data = base64.b64encode(svg_data.encode("utf-8")).decode("utf-8")
    return f"url('data:image/svg+xml;base64,{b64_data}')"


def render_clickable_board(game: ChessGame) -> None:
    st.subheader("ChessBoardWidget")
    st.caption("Click a piece, then click destination square to move.")
    
    # Pre-calculate piece images for CSS
    piece_styles = []
    for color in [chess.WHITE, chess.BLACK]:
        for piece_type in [chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN, chess.KING]:
            piece = chess.Piece(piece_type, color)
            symbol = piece.symbol()
            css_val = get_piece_style(piece)
            css_class = f"piece-{symbol}"
            
            # CSS selector to target the button inside the column that has our marker
            rule = f"""
            div[data-testid="column"]:has(div.{css_class}) button {{
                background-image: {css_val} !important;
                background-repeat: no-repeat !important;
                background-position: center !important;
                background-size: 85% !important;
            }}
            """
            piece_styles.append(rule)
            
    piece_css = "\n".join(piece_styles)

    # CSS to style the board - refined for robustness
    st.markdown(
        f"""
        <style>
        /* 1. Remove Gaps from Board Rows */
        div[data-testid="stHorizontalBlock"]:has(div.board-marker) {{
            gap: 0px !important;
        }}

        /* 2. Remove Padding and reset Columns */
        div[data-testid="column"]:has(div.board-marker) {{
            padding: 0px !important;
            flex: 1 1 0% !important;
            min-width: 0px !important;
        }}

        /* 3. Style the Buttons to look like squares */
        div[data-testid="column"]:has(div.board-marker) button {{
            width: 100% !important;
            aspect-ratio: 1 / 1 !important;
            border-radius: 0px !important;
            border: none !important;
            padding: 0px !important;
            margin: 0px !important;
            font-size: 0px !important; /* Hide unicode text */
            line-height: 1 !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            box-shadow: none !important;
            transition: background-color 0.1s !important;
        }}
        
        /* 4. Square Coloring Logic */
        div[data-testid="column"]:has(div.light-square) button {{
            background-color: #f0d9b5 !important;
        }}
        div[data-testid="column"]:has(div.dark-square) button {{
            background-color: #b58863 !important;
        }}
        
        /* 5. Highlight Logic */
        div[data-testid="column"]:has(div.selected-square) button {{
            background-color: #f5f682 !important; /* Yellow highlight */
            box-shadow: inset 0 0 0 4px rgba(255,255,0,0.5) !important;
        }}
        div[data-testid="column"]:has(div.target-square) button {{
            background: radial-gradient(rgba(0,0,0,0.2) 19%, transparent 20%) !important;
            background-color: inherit !important;
        }}
        div[data-testid="column"]:has(div.target-square) button:hover {{
            background: radial-gradient(rgba(0,0,0,0.4) 19%, transparent 20%) !important;
            background-color: inherit !important;
        }}

        /* 6. Piece Images Injection */
        {piece_css}
        
        /* 7. Coordinate Labels */
        /* Rank numbers */
        div[data-testid="column"]:has(div.coord-rank) button::before {{
            content: attr(data-rank);
            position: absolute;
            top: 2px;
            left: 2px;
            font-size: clamp(8px, 1.2vw, 12px);
            font-weight: bold;
            color: inherit;
            opacity: 0.8;
            pointer-events: none;
            z-index: 10;
        }}
        div[data-testid="column"]:has(div.light-square.coord-rank) button::before {{ color: #b58863; }}
        div[data-testid="column"]:has(div.dark-square.coord-rank) button::before {{ color: #f0d9b5; }}

        /* File letters */
        div[data-testid="column"]:has(div.coord-file) button::after {{
            content: attr(data-file);
            position: absolute;
            bottom: 1px;
            right: 2px;
            font-size: clamp(8px, 1.2vw, 12px);
            font-weight: bold;
            color: inherit;
            opacity: 0.8;
            pointer-events: none;
            z-index: 10;
        }}
        div[data-testid="column"]:has(div.light-square.coord-file) button::after {{ color: #b58863; }}
        div[data-testid="column"]:has(div.dark-square.coord-file) button::after {{ color: #f0d9b5; }}

        /* Remove hover border effects from Streamlit */
        div[data-testid="column"]:has(div.board-marker) button:focus {{
            box-shadow: none !important;
            outline: none !important;
        }}
        div[data-testid="column"]:has(div.board-marker) button:active {{
            filter: brightness(0.95);
        }}
        </style>
        """,
        unsafe_allow_html=True
    )

    selected_square: Optional[str] = st.session_state.selected_square
    legal_targets = set(game.legal_targets(selected_square)) if selected_square else set()

    files = list("abcdefgh")
    ranks = list(range(8, 0, -1))
    if st.session_state.board_orientation == "black":
        files = list(reversed(files))
        ranks = list(range(1, 9))

    clicked_square: Optional[str] = None

    # Render Board Grid
    for rank in ranks:
        cols = st.columns(8) # standard columns, we strip gap via CSS
        for file_idx, file_name in enumerate(files):
            square_name = f"{file_name}{rank}"
            
            # 1. Calculate Colors/Classes
            file_num = ord(file_name) - ord("a")
            rank_num = rank - 1
            is_light = (file_num + rank_num) % 2 == 0
            color_class = "light-square" if is_light else "dark-square"
            
            # 2. Determine Piece info
            piece_obj = game.board.piece_at(chess.parse_square(square_name))
            piece_class = f"piece-{piece_obj.symbol()}" if piece_obj else ""
            
            # 3. Determine Selection States
            state_classes = []
            if square_name == selected_square:
                state_classes.append("selected-square")
            elif square_name in legal_targets:
                state_classes.append("target-square")
                
            # 4. Coordinates Logic
            coord_classes = []
            display_rank = str(rank) if file_name == files[0] else ""
            display_file = file_name if rank == ranks[-1] else ""
            
            if display_rank: coord_classes.append("coord-rank")
            if display_file: coord_classes.append("coord-file")

            # 5. Render
            with cols[file_idx]:
                # Inject Hidden Marker
                marker_html = f'<div class="board-marker {color_class} {piece_class} {" ".join(state_classes)} {" ".join(coord_classes)}" style="display:none;"></div>'
                st.markdown(marker_html, unsafe_allow_html=True)
                
                # Note: We can't actually inject 'data-rank' into the button easily.
                # However, the CSS :has() selector targets the column.
                # The ::before on the button won't see attributes on the div.
                # So we use the helper div rendering we devised earlier in the thought process?
                # BETTER APPROACH for coordinates:
                # Render absolute divs OVER the button using markdown.
                
                if display_rank:
                    st.markdown(f'<div style="position:absolute; z-index:1; pointer-events:none; font-size:10px; font-weight:bold; color:{"#b58863" if is_light else "#f0d9b5"}; top:2px; left:2px;">{display_rank}</div>', unsafe_allow_html=True)
                
                if display_file:
                    st.markdown(f'<div style="position:absolute; z-index:1; pointer-events:none; font-size:10px; font-weight:bold; color:{"#b58863" if is_light else "#f0d9b5"}; bottom:2px; right:2px;">{display_file}</div>', unsafe_allow_html=True)

                if st.button(
                    " ",
                    key=f"btn_{square_name}",
                    use_container_width=True,
                    help=f"{square_name}{': ' + piece_obj.symbol() if piece_obj else ''}"
                ):
                    clicked_square = square_name

    # Handle Click
    if clicked_square:
        handle_square_click(game, clicked_square)
        st.rerun()


def render_player_status(game: ChessGame) -> None:
    st.subheader("PlayerStatus")
    status = game.status()

    if game.winner == "draw":
        state_line = "Result: Draw"
    elif game.winner == "w":
        state_line = "Winner: White"
    elif game.winner == "b":
        state_line = "Winner: Black"
    else:
        state_line = f"Turn: {'White' if game.turn == 'w' else 'Black'}"

    st.write(state_line)
    st.write(f"White Time: {format_clock(st.session_state.white_time_seconds)}")
    st.write(f"Black Time: {format_clock(st.session_state.black_time_seconds)}")
    st.write(f"White Captures: {' '.join(game.captured_pieces['w']) if game.captured_pieces['w'] else '-'}")
    st.write(f"Black Captures: {' '.join(game.captured_pieces['b']) if game.captured_pieces['b'] else '-'}")

    if status.in_check and not status.is_game_over:
        st.caption("Check")
    elif status.reason is not None:
        st.caption(f"Game End: {status.reason}")


def render_game_controls(game: ChessGame) -> None:
    st.subheader("GameControls")
    left, middle, right = st.columns(3)

    with left:
        if st.button("Undo", use_container_width=True, disabled=len(game.board.move_stack) == 0):
            game.undo()
            st.session_state.last_tick = time.time()
            st.rerun()

    with middle:
        if st.button("Reset", use_container_width=True):
            game.reset()
            seconds = to_board_seconds(int(st.session_state.initial_minutes))
            st.session_state.white_time_seconds = seconds
            st.session_state.black_time_seconds = seconds
            st.session_state.selected_square = None
            st.session_state.last_tick = time.time()
            st.rerun()

    with right:
        if st.button("Resign", use_container_width=True, disabled=game.status().is_game_over):
            game.resign(game.turn)
            st.rerun()


def render_move_history(game: ChessGame) -> None:
    st.subheader("MoveHistoryPanel")
    if not game.move_history:
        st.caption("No moves yet.")
        return

    rows = [
        {
            "#": entry.index,
            "Turn": "White" if entry.color == "w" else "Black",
            "SAN": entry.san,
            "Move": f"{entry.from_square}{entry.to_square}",
            "Promo": entry.promotion or "",
        }
        for entry in game.move_history
    ]
    st.dataframe(rows, use_container_width=True, hide_index=True)


def render_metadata(game: ChessGame) -> None:
    with st.expander("FEN / PGN"):
        st.code(game.fen, language="text")
        st.code(game.pgn or "-", language="text")


def render_sidebar_settings(game: ChessGame) -> None:
    with st.sidebar:
        st.header("Game Setup")
        st.session_state.initial_minutes = int(
            st.number_input(
                "Initial Time (minutes)",
                min_value=1,
                max_value=180,
                value=int(st.session_state.initial_minutes),
                step=1,
            )
        )
        st.session_state.increment_seconds = int(
            st.number_input(
                "Increment (seconds per move)",
                min_value=0,
                max_value=60,
                value=int(st.session_state.increment_seconds),
                step=1,
            )
        )
        st.session_state.board_orientation = st.selectbox(
            "Board Orientation",
            options=["white", "black"],
            index=0 if st.session_state.board_orientation == "white" else 1,
        )
        st.session_state.promotion_choice = st.selectbox(
            "Default Promotion",
            options=["q", "r", "b", "n"],
            index=["q", "r", "b", "n"].index(st.session_state.promotion_choice),
        )

        if st.button("Start New Game With Settings", use_container_width=True):
            game.reset()
            seconds = to_board_seconds(int(st.session_state.initial_minutes))
            st.session_state.white_time_seconds = seconds
            st.session_state.black_time_seconds = seconds
            st.session_state.selected_square = None
            st.session_state.last_tick = time.time()
            st.rerun()


def main() -> None:
    st.set_page_config(page_title="Chess App", layout="wide")
    init_session_state()

    game: ChessGame = st.session_state.game

    render_sidebar_settings(game)

    if HAS_AUTOREFRESH:
        st_autorefresh(interval=1000, key="chess_clock_refresh")

    sync_clock(game)

    st.title("Production Chess App")
    st.caption("Mouse-first Streamlit chess app with configurable time control and isolated game logic.")

    left_column, right_column = st.columns([1.8, 1.0], gap="large")

    with left_column:
        render_clickable_board(game)

    with right_column:
        render_player_status(game)
        st.write("")
        render_game_controls(game)
        st.write("")
        render_move_history(game)
        st.write("")
        render_metadata(game)


if __name__ == "__main__":
    main()
