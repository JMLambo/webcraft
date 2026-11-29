// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web.shaderpack;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The expression language of {@code shaders.properties}: custom uniforms and variables
 * ({@code uniform.float.x = ...}, {@code variable.vec3.y = ...}) and program switches
 * ({@code program.composite1.enabled = BLOOM && !DOF}).
 *
 * <p>Values are float scalars, vectors (2..4), or column-major square matrices (mat2=4, mat3=9,
 * mat4=16). Booleans are 0/1, ints are truncated by the caller. Supports arithmetic, bitwise,
 * comparison and logic operators, ternary {@code ?:}, {@code if()} chains, swizzles, matrix
 * bracket indexing ({@code mat[i]}, {@code mat[i][j]}, {@code mat.1.1}), matrix*vector and
 * matrix*matrix multiplication, constructors ({@code vec2..4}, {@code ivec2..4}, {@code bvec2..4},
 * {@code mat2..4}, {@code float}, {@code int}, {@code bool}), and the OptiFine/Iris function set.
 */
public final class PackExpression {
	/** Supplies named values; returns null for an unknown name. */
	public interface Scope {
		float[] get(String name);
	}

	/** Mutable value holder for pre-bound zero-lookup variable access (subclassed by {@code ShaderUniforms.Slot}). */
	public static class Slot {
		public float[] value;

		public Slot(final int length) {
			this.value = new float[length];
		}
	}

	/** Resolves a variable name to a mutable {@link Slot}, or null if unbound. */
	public interface SlotResolver {
		Slot resolve(String name);
	}

	private static final float[] ZERO_1 = {0.0F};
	private static final float[] ONE_1 = {1.0F};

	private abstract static class Node {
		float[] out;

		abstract float[] eval(Context ctx);

		void bind(final SlotResolver resolver) {
		}

		boolean isMatrix() {
			return false;
		}

		final float[] buf(final int n) {
			float[] b = this.out;
			if (b == null || b.length != n) {
				b = new float[n];
				this.out = b;
			}
			return b;
		}
	}

	/** Per-evaluation state: the scope plus smoothing memory and the frame time. */
	public static final class Context {
		public Scope scope;
		public float frameTime;
		final Map<String, float[]> smoothState = new HashMap<>();
	}

	private final Node root;
	private final String text;
	private final Set<String> vars;
	private boolean bound;
	/** Every smooth() call in every expression gets its own state slot in the shared Context. */
	private static int smoothCounter;

	private PackExpression(final String text, final Node root, final Set<String> vars) {
		this.text = text;
		this.root = root;
		this.vars = Collections.unmodifiableSet(vars);
	}

	public String text() {
		return this.text;
	}

	/** All variable names referenced by this expression. */
	public Set<String> referencedVars() {
		return this.vars;
	}

	/** Pre-binds every {@code Var} to its {@link Slot} and every {@code Smooth} to an inline state array. */
	public void bind(final SlotResolver resolver) {
		this.root.bind(resolver);
		this.bound = true;
	}

	public boolean isBound() {
		return this.bound;
	}

	public float[] eval(final Context ctx) {
		try {
			return this.root.eval(ctx);
		} catch (RuntimeException e) {
			return ZERO_1;
		}
	}

	/** Parses; throws IllegalArgumentException on syntax errors. */
	public static PackExpression parse(final String text) {
		Parser p = new Parser(text);
		Node n = p.ternaryOrOr();
		if (p.pos < p.tokens.size()) {
			throw new IllegalArgumentException("unexpected '" + p.tokens.get(p.pos) + "' in " + text);
		}
		return new PackExpression(text, n, p.vars);
	}

	// ---- parser ----

	private static final class Parser {
		final List<String> tokens = new ArrayList<>();
		final Set<String> vars = new LinkedHashSet<>();
		int pos;

		Parser(final String text) {
			List<String> raw = GlslPreprocessor.tokenize(text);
			for (int i = 0; i < raw.size(); i++) {
				String t = raw.get(i);
				if (t.trim().isEmpty()) {
					continue;
				}
				if (i + 1 < raw.size()) {
					String two = t + raw.get(i + 1);
					if (two.equals("&&") || two.equals("||") || two.equals("==") || two.equals("!=")
						|| two.equals("<=") || two.equals(">=") || two.equals("<<") || two.equals(">>")) {
						this.tokens.add(two);
						i++;
						continue;
					}
				}
				this.tokens.add(t);
			}
		}

		String peek() {
			return this.pos < this.tokens.size() ? this.tokens.get(this.pos) : "";
		}

		boolean eat(final String t) {
			if (this.peek().equals(t)) {
				this.pos++;
				return true;
			}
			return false;
		}

		Node ternaryOrOr() {
			Node c = this.binary(0);
			if (this.eat("?")) {
				Node a = this.ternaryOrOr();
				this.eat(":");
				Node b = this.ternaryOrOr();
				return call("if", List.of(c, a, b));
			}
			return c;
		}

		static final String[][] LEVELS = {
			{"||"}, {"&&"}, {"|"}, {"^"}, {"&"}, {"==", "!="}, {"<", ">", "<=", ">="}, {"<<", ">>"}, {"+", "-"}, {"*", "/", "%"}
		};

		Node binary(final int level) {
			if (level >= LEVELS.length) {
				return this.unary();
			}
			Node left = this.binary(level + 1);
			while (true) {
				String op = null;
				for (String o : LEVELS[level]) {
					if (this.peek().equals(o)) {
						op = o;
						break;
					}
				}
				if (op == null) {
					return left;
				}
				this.pos++;
				Node right = this.binary(level + 1);
				left = new BinOp(op, left, right);
			}
		}

		Node unary() {
			if (this.eat("-")) {
				Node inner = this.unary();
				return new BinOp("-", new Const(0.0F), inner);
			}
			if (this.eat("+")) {
				return this.unary();
			}
			if (this.eat("!")) {
				Node inner = this.unary();
				return new Not(inner);
			}
			if (this.eat("~")) {
				Node inner = this.unary();
				return new BitNot(inner);
			}
			return this.postfix(this.primary());
		}

		Node postfix(Node n) {
			while (true) {
				String t = this.peek();
				if (t.startsWith(".") && t.length() > 1 && Character.isDigit(t.charAt(1))) {
					// matrix element: gbufferProjection.1.1 (column, then row)
					String[] parts = t.substring(1).split("[.]");
					if (parts.length == 2) {
						this.pos++;
						n = new MatrixElement(n, Integer.parseInt(parts[0]), Integer.parseInt(parts[1]));
						continue;
					}
				}
				if (t.equals(".")) {
					this.pos++;
					String swizzle = this.peek();
					this.pos++;
					n = new Swizzle(n, swizzle);
					continue;
				}
				if (t.equals("[")) {
					this.pos++;
					Node idx = this.ternaryOrOr();
					this.eat("]");
					n = new Index(n, idx);
					continue;
				}
				break;
			}
			return n;
		}

		Node primary() {
			String t = this.peek();
			if (t.isEmpty()) {
				throw new IllegalArgumentException("unexpected end");
			}
			this.pos++;
			if (t.equals("(")) {
				Node n = this.ternaryOrOr();
				this.eat(")");
				return n;
			}
			char c = t.charAt(0);
			if (Character.isDigit(c) || c == '.') {
				return new Const((float) GlslPreprocessor.parseNumber(t));
			}
			if (GlslPreprocessor.isIdentStart(c)) {
				if (this.eat("(")) {
					List<Node> args = new ArrayList<>();
					if (!this.eat(")")) {
						do {
							args.add(this.ternaryOrOr());
						} while (this.eat(","));
						this.eat(")");
					}
					return call(t, args);
				}
				switch (t) {
					case "true": return new Const(1.0F);
					case "false": return new Const(0.0F);
					case "pi": return new Const((float) Math.PI);
					default:
						this.vars.add(t);
						return new Var(t);
				}
			}
			throw new IllegalArgumentException("unexpected '" + t + "'");
		}
	}

	private static Node call(final String name, final List<Node> args) {
		if (name.equals("smooth")) {
			int id = smoothCounter++;
			return new Smooth(id, args);
		}
		return new Call(name, args);
	}

	private static final class Const extends Node {
		final float[] v;

		Const(final float v) {
			this.v = new float[] {v};
		}

		@Override
		float[] eval(final Context ctx) {
			return this.v;
		}
	}

	private static final class Var extends Node {
		final String name;
		Slot bound;

		Var(final String name) {
			this.name = name;
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.bound = resolver == null ? null : resolver.resolve(this.name);
		}

		@Override
		float[] eval(final Context ctx) {
			Slot s = this.bound;
			if (s != null) {
				float[] v = s.value;
				return v == null ? ZERO_1 : v;
			}
			float[] v = ctx.scope == null ? null : ctx.scope.get(this.name);
			return v == null ? ZERO_1 : v;
		}
	}

	private static final class MatrixElement extends Node {
		final Node inner;
		final int col;
		final int row;

		MatrixElement(final Node inner, final int col, final int row) {
			this.inner = inner;
			this.col = col;
			this.row = row;
			this.out = new float[1];
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.inner.bind(resolver);
		}

		@Override
		float[] eval(final Context ctx) {
			float[] v = this.inner.eval(ctx);
			int dim = v.length == 16 ? 4 : v.length == 9 ? 3 : v.length == 4 ? 2 : 4;
			int idx = this.col * dim + this.row;
			this.out[0] = idx >= 0 && idx < v.length ? v[idx] : 0.0F;
			return this.out;
		}
	}

	private static final class Index extends Node {
		final Node target;
		final Node index;

		Index(final Node target, final Node index) {
			this.target = target;
			this.index = index;
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.target.bind(resolver);
			this.index.bind(resolver);
		}

		@Override
		float[] eval(final Context ctx) {
			float[] v = this.target.eval(ctx);
			int i = (int) this.index.eval(ctx)[0];
			if (v.length == 16) {
				float[] r = this.buf(4);
				if (i < 0 || i >= 4) {
					r[0] = 0.0F; r[1] = 0.0F; r[2] = 0.0F; r[3] = 0.0F;
				} else {
					int base = i * 4;
					r[0] = v[base]; r[1] = v[base + 1]; r[2] = v[base + 2]; r[3] = v[base + 3];
				}
				return r;
			}
			if (v.length == 9) {
				float[] r = this.buf(3);
				if (i < 0 || i >= 3) {
					r[0] = 0.0F; r[1] = 0.0F; r[2] = 0.0F;
				} else {
					int base = i * 3;
					r[0] = v[base]; r[1] = v[base + 1]; r[2] = v[base + 2];
				}
				return r;
			}
			if (v.length == 4 && this.target.isMatrix()) {
				float[] r = this.buf(2);
				if (i < 0 || i >= 2) {
					r[0] = 0.0F; r[1] = 0.0F;
				} else {
					int base = i * 2;
					r[0] = v[base]; r[1] = v[base + 1];
				}
				return r;
			}
			float[] r = this.buf(1);
			r[0] = i >= 0 && i < v.length ? v[i] : 0.0F;
			return r;
		}
	}

	private static final class Swizzle extends Node {
		final Node inner;
		final int[] idx;

		Swizzle(final Node inner, final String swizzle) {
			this.inner = inner;
			this.idx = new int[swizzle.length()];
			for (int i = 0; i < swizzle.length(); i++) {
				char c = swizzle.charAt(i);
				int xyzw = "xyzw".indexOf(c);
				int rgba = "rgba".indexOf(c);
				this.idx[i] = xyzw >= 0 ? xyzw : rgba >= 0 ? rgba : Math.max(0, "stpq".indexOf(c));
			}
			this.out = new float[this.idx.length];
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.inner.bind(resolver);
		}

		@Override
		float[] eval(final Context ctx) {
			float[] v = this.inner.eval(ctx);
			float[] r = this.out;
			for (int i = 0; i < r.length; i++) {
				int k = this.idx[i];
				r[i] = k < v.length ? v[k] : 0.0F;
			}
			return r;
		}
	}

	private static final class Not extends Node {
		final Node inner;

		Not(final Node inner) {
			this.inner = inner;
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.inner.bind(resolver);
		}

		@Override
		float[] eval(final Context ctx) {
			float[] v = this.inner.eval(ctx);
			float[] r = this.buf(v.length);
			for (int i = 0; i < v.length; i++) {
				r[i] = v[i] != 0.0F ? 0.0F : 1.0F;
			}
			return r;
		}
	}

	private static final class BitNot extends Node {
		final Node inner;

		BitNot(final Node inner) {
			this.inner = inner;
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.inner.bind(resolver);
		}

		@Override
		float[] eval(final Context ctx) {
			float[] v = this.inner.eval(ctx);
			float[] r = this.buf(v.length);
			for (int i = 0; i < v.length; i++) {
				r[i] = (float) (~(int) v[i]);
			}
			return r;
		}
	}

	private static final class BinOp extends Node {
		static final int OP_ADD = 0, OP_SUB = 1, OP_MUL = 2, OP_DIV = 3, OP_MOD = 4;
		static final int OP_AND = 5, OP_OR = 6, OP_EQ = 7, OP_NE = 8, OP_LT = 9, OP_GT = 10, OP_LE = 11, OP_GE = 12;
		static final int OP_BAND = 13, OP_BOR = 14, OP_BXOR = 15, OP_SHL = 16, OP_SHR = 17;

		final int op;
		final Node a;
		final Node b;

		BinOp(final String op, final Node a, final Node b) {
			this.op = decodeOp(op);
			this.a = a;
			this.b = b;
		}

		private static int decodeOp(final String s) {
			switch (s) {
				case "+": return OP_ADD;
				case "-": return OP_SUB;
				case "*": return OP_MUL;
				case "/": return OP_DIV;
				case "%": return OP_MOD;
				case "&&": return OP_AND;
				case "||": return OP_OR;
				case "==": return OP_EQ;
				case "!=": return OP_NE;
				case "<": return OP_LT;
				case ">": return OP_GT;
				case "<=": return OP_LE;
				case ">=": return OP_GE;
				case "&": return OP_BAND;
				case "|": return OP_BOR;
				case "^": return OP_BXOR;
				case "<<": return OP_SHL;
				case ">>": return OP_SHR;
				default: return -1;
			}
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.a.bind(resolver);
			this.b.bind(resolver);
		}

		@Override
		boolean isMatrix() {
			if (this.op == OP_MUL) {
				return this.a.isMatrix() && this.b.isMatrix();
			}
			if (this.op == OP_ADD || this.op == OP_SUB || this.op == OP_DIV) {
				return this.a.isMatrix() || this.b.isMatrix();
			}
			return false;
		}

		@Override
		float[] eval(final Context ctx) {
			float[] x = this.a.eval(ctx);
			int op = this.op;
			if (op == OP_AND && x[0] == 0.0F) {
				return ZERO_1;
			}
			if (op == OP_OR && x[0] != 0.0F) {
				return ONE_1;
			}
			float[] y = this.b.eval(ctx);
			if (op >= OP_AND && op <= OP_GE) {
				float l = x[0];
				float r = y[0];
				boolean v;
				switch (op) {
					case OP_EQ: v = l == r; break;
					case OP_NE: v = l != r; break;
					case OP_LT: v = l < r; break;
					case OP_GT: v = l > r; break;
					case OP_LE: v = l <= r; break;
					case OP_GE: v = l >= r; break;
					case OP_AND: v = l != 0.0F && r != 0.0F; break;
					default: v = l != 0.0F || r != 0.0F; break;
				}
				return v ? ONE_1 : ZERO_1;
			}
			if (op == OP_MUL) {
				float[] matProd = this.tryMatrixMultiply(x, y, this.a.isMatrix(), this.b.isMatrix());
				if (matProd != null) {
					return matProd;
				}
			}
			int xLen = x.length;
			int yLen = y.length;
			int n = xLen >= yLen ? xLen : yLen;
			float[] r = this.buf(n);
			for (int i = 0; i < n; i++) {
				float l = x[i < xLen ? i : xLen - 1];
				float rv = y[i < yLen ? i : yLen - 1];
				switch (op) {
					case OP_ADD: r[i] = l + rv; break;
					case OP_SUB: r[i] = l - rv; break;
					case OP_MUL: r[i] = l * rv; break;
					case OP_DIV: r[i] = rv == 0.0F ? 0.0F : l / rv; break;
					case OP_MOD: r[i] = rv == 0.0F ? 0.0F : l % rv; break;
					case OP_BAND: r[i] = (float) ((int) l & (int) rv); break;
					case OP_BOR: r[i] = (float) ((int) l | (int) rv); break;
					case OP_BXOR: r[i] = (float) ((int) l ^ (int) rv); break;
					case OP_SHL: r[i] = (float) ((int) l << (int) rv); break;
					case OP_SHR: r[i] = (float) ((int) l >> (int) rv); break;
					default: r[i] = 0.0F; break;
				}
			}
			return r;
		}

		private float[] tryMatrixMultiply(final float[] x, final float[] y, final boolean xIsMat, final boolean yIsMat) {
			if (x.length == 16 && y.length == 16) {
				return matMulInto(x, y, 4, this.buf(16));
			}
			if (x.length == 16 && y.length == 4) {
				return matVecMulInto(x, y, 4, this.buf(4));
			}
			if (x.length == 4 && y.length == 16) {
				return vecMatMulInto(x, y, 4, this.buf(4));
			}
			if (x.length == 9 && y.length == 9) {
				return matMulInto(x, y, 3, this.buf(9));
			}
			if (x.length == 9 && y.length == 3) {
				return matVecMulInto(x, y, 3, this.buf(3));
			}
			if (x.length == 3 && y.length == 9) {
				return vecMatMulInto(x, y, 3, this.buf(3));
			}
			if (x.length == 4 && y.length == 4 && xIsMat && yIsMat) {
				return matMulInto(x, y, 2, this.buf(4));
			}
			if (x.length == 4 && y.length == 2) {
				return matVecMulInto(x, y, 2, this.buf(2));
			}
			if (x.length == 2 && y.length == 4) {
				return vecMatMulInto(x, y, 2, this.buf(2));
			}
			return null;
		}
	}

	private static float[] matMulInto(final float[] a, final float[] b, final int d, final float[] out) {
		for (int col = 0; col < d; col++) {
			for (int row = 0; row < d; row++) {
				float sum = 0.0F;
				for (int k = 0; k < d; k++) {
					sum += a[k * d + row] * b[col * d + k];
				}
				out[col * d + row] = sum;
			}
		}
		return out;
	}

	private static float[] matVecMulInto(final float[] m, final float[] v, final int d, final float[] out) {
		for (int row = 0; row < d; row++) {
			float sum = 0.0F;
			for (int col = 0; col < d; col++) {
				sum += m[col * d + row] * v[col];
			}
			out[row] = sum;
		}
		return out;
	}

	private static float[] vecMatMulInto(final float[] v, final float[] m, final int d, final float[] out) {
		for (int col = 0; col < d; col++) {
			float sum = 0.0F;
			for (int row = 0; row < d; row++) {
				sum += v[row] * m[col * d + row];
			}
			out[col] = sum;
		}
		return out;
	}

	private static final class Smooth extends Node {
		private static final double LN_100 = Math.log(100.0);
		final String key;
		final List<Node> args;
		float[] boundState;
		boolean boundMode;

		Smooth(final int id, final List<Node> args) {
			this.key = "s" + id;
			this.args = args;
		}

		@Override
		void bind(final SlotResolver resolver) {
			this.boundMode = true;
			for (int i = 0, n = this.args.size(); i < n; i++) {
				this.args.get(i).bind(resolver);
			}
		}

		@Override
		float[] eval(final Context ctx) {
			Node valueNode;
			float up = 1.0F;
			float down;
			int n = this.args.size();
			if (n >= 4) {
				valueNode = this.args.get(1);
				up = this.args.get(2).eval(ctx)[0];
				down = this.args.get(3).eval(ctx)[0];
			} else if (n == 3) {
				valueNode = this.args.get(0);
				up = this.args.get(1).eval(ctx)[0];
				down = this.args.get(2).eval(ctx)[0];
			} else if (n == 2) {
				valueNode = this.args.get(0);
				up = this.args.get(1).eval(ctx)[0];
				down = up;
			} else if (n == 1) {
				valueNode = this.args.get(0);
				down = up;
			} else {
				return ZERO_1;
			}
			float[] target = valueNode.eval(ctx);
			float[] state;
			if (this.boundMode) {
				state = this.boundState;
				if (state == null || state.length != target.length) {
					state = new float[target.length];
					System.arraycopy(target, 0, state, 0, target.length);
					this.boundState = state;
					return state;
				}
			} else {
				state = ctx.smoothState.get(this.key);
				if (state == null || state.length != target.length) {
					state = target.clone();
					ctx.smoothState.put(this.key, state);
					return state;
				}
			}
			float ft = ctx.frameTime;
			for (int i = 0; i < state.length; i++) {
				float t = target[i] > state[i] ? up : down;
				float k = t <= 0.0F ? 1.0F : (float) (1.0 - Math.exp(-ft * LN_100 / t));
				state[i] += (target[i] - state[i]) * k;
			}
			return state;
		}
	}

	private static final class Call extends Node {
		private static final double INV_LN_2 = 1.0 / Math.log(2.0);
		private static final int FN_UNKNOWN = 0;
		private static final int FN_IF = 1, FN_FLOAT = 2, FN_INT = 3, FN_BOOL = 4;
		private static final int FN_VEC2 = 5, FN_VEC3 = 6, FN_VEC4 = 7;
		private static final int FN_IVEC2 = 8, FN_IVEC3 = 9, FN_IVEC4 = 10;
		private static final int FN_BVEC2 = 11, FN_BVEC3 = 12, FN_BVEC4 = 13;
		private static final int FN_MAT2 = 14, FN_MAT3 = 15, FN_MAT4 = 16;
		private static final int FN_TRANSPOSE = 17, FN_DETERMINANT = 18, FN_INVERSE = 19;
		private static final int FN_IN = 20, FN_BETWEEN = 21, FN_EQUALS = 22;
		private static final int FN_CLAMP = 23, FN_MIX = 24, FN_SMOOTHSTEP = 25, FN_STEP = 26;
		private static final int FN_MIN = 27, FN_MAX = 28;
		private static final int FN_FRACT = 29, FN_ABS = 30, FN_SIN = 31, FN_COS = 32, FN_TAN = 33;
		private static final int FN_ASIN = 34, FN_ACOS = 35, FN_SINH = 36, FN_COSH = 37, FN_TANH = 38;
		private static final int FN_ATAN = 39, FN_ATAN2 = 40, FN_RADIANS = 41, FN_DEGREES = 42;
		private static final int FN_POW = 43, FN_SQRT = 44, FN_INVERSESQRT = 45;
		private static final int FN_EXP = 46, FN_EXP2 = 47, FN_EXP10 = 48;
		private static final int FN_LOG = 49, FN_LOG2 = 50, FN_LOG10 = 51;
		private static final int FN_FLOOR = 52, FN_CEIL = 53, FN_ROUND = 54, FN_TRUNC = 55;
		private static final int FN_SIGN = 56, FN_MOD = 57, FN_HYPOT = 58;
		private static final int FN_LENGTH = 59, FN_DISTANCE = 60, FN_DOT = 61, FN_CROSS = 62;
		private static final int FN_NORMALIZE = 63, FN_REFLECT = 64, FN_RANDOM = 65, FN_DEFINED = 66;

		final int fn;
		final List<Node> args;
		final float[][] argVals;

		Call(final String name, final List<Node> args) {
			this.fn = decodeFn(name);
			this.args = args;
			this.argVals = (this.fn == FN_MIN || this.fn == FN_MAX) ? new float[args.size()][] : null;
		}

		private static int decodeFn(final String name) {
			switch (name) {
				case "if": return FN_IF;
				case "float": return FN_FLOAT;
				case "int": return FN_INT;
				case "bool": return FN_BOOL;
				case "vec2": return FN_VEC2;
				case "vec3": return FN_VEC3;
				case "vec4": return FN_VEC4;
				case "ivec2": return FN_IVEC2;
				case "ivec3": return FN_IVEC3;
				case "ivec4": return FN_IVEC4;
				case "bvec2": return FN_BVEC2;
				case "bvec3": return FN_BVEC3;
				case "bvec4": return FN_BVEC4;
				case "mat2": return FN_MAT2;
				case "mat3": return FN_MAT3;
				case "mat4": return FN_MAT4;
				case "transpose": return FN_TRANSPOSE;
				case "determinant": return FN_DETERMINANT;
				case "inverse": return FN_INVERSE;
				case "in": return FN_IN;
				case "between": return FN_BETWEEN;
				case "equals": return FN_EQUALS;
				case "clamp": return FN_CLAMP;
				case "mix":
				case "lerp": return FN_MIX;
				case "smoothstep": return FN_SMOOTHSTEP;
				case "step": return FN_STEP;
				case "min": return FN_MIN;
				case "max": return FN_MAX;
				case "frac":
				case "fract": return FN_FRACT;
				case "abs": return FN_ABS;
				case "sin": return FN_SIN;
				case "cos": return FN_COS;
				case "tan": return FN_TAN;
				case "asin": return FN_ASIN;
				case "acos": return FN_ACOS;
				case "sinh": return FN_SINH;
				case "cosh": return FN_COSH;
				case "tanh": return FN_TANH;
				case "atan": return FN_ATAN;
				case "atan2": return FN_ATAN2;
				case "torad":
				case "radians": return FN_RADIANS;
				case "todeg":
				case "degrees": return FN_DEGREES;
				case "pow": return FN_POW;
				case "sqrt": return FN_SQRT;
				case "inversesqrt": return FN_INVERSESQRT;
				case "exp": return FN_EXP;
				case "exp2": return FN_EXP2;
				case "exp10": return FN_EXP10;
				case "log": return FN_LOG;
				case "log2": return FN_LOG2;
				case "log10": return FN_LOG10;
				case "floor": return FN_FLOOR;
				case "ceil": return FN_CEIL;
				case "round": return FN_ROUND;
				case "trunc": return FN_TRUNC;
				case "sign":
				case "signum": return FN_SIGN;
				case "fmod":
				case "mod": return FN_MOD;
				case "hypot": return FN_HYPOT;
				case "length": return FN_LENGTH;
				case "distance": return FN_DISTANCE;
				case "dot": return FN_DOT;
				case "cross": return FN_CROSS;
				case "normalize": return FN_NORMALIZE;
				case "reflect": return FN_REFLECT;
				case "random": return FN_RANDOM;
				case "defined": return FN_DEFINED;
				default: return FN_UNKNOWN;
			}
		}

		@Override
		void bind(final SlotResolver resolver) {
			for (int i = 0, n = this.args.size(); i < n; i++) {
				this.args.get(i).bind(resolver);
			}
		}

		@Override
		boolean isMatrix() {
			return this.fn == FN_MAT2 || this.fn == FN_MAT3 || this.fn == FN_MAT4
				|| this.fn == FN_TRANSPOSE || this.fn == FN_INVERSE;
		}

		private float[] v(final Context ctx, final int i) {
			return i < this.args.size() ? this.args.get(i).eval(ctx) : ZERO_1;
		}

		private float a(final Context ctx, final int i) {
			return i < this.args.size() ? this.args.get(i).eval(ctx)[0] : 0.0F;
		}

		private float[] vec1(final float v) {
			float[] r = this.buf(1);
			r[0] = v;
			return r;
		}

		@Override
		float[] eval(final Context ctx) {
			switch (this.fn) {
				case FN_IF: {
					int i = 0;
					for (; i + 1 < this.args.size(); i += 2) {
						if (this.args.get(i).eval(ctx)[0] != 0.0F) {
							return this.args.get(i + 1).eval(ctx);
						}
					}
					return i < this.args.size() ? this.args.get(i).eval(ctx) : ZERO_1;
				}
				case FN_FLOAT:
					return this.vec1(this.a(ctx, 0));
				case FN_INT:
					return this.vec1((float) (int) this.a(ctx, 0));
				case FN_BOOL:
					return this.a(ctx, 0) != 0.0F ? ONE_1 : ZERO_1;
				case FN_VEC2: return this.packVec(ctx, 2, 0);
				case FN_VEC3: return this.packVec(ctx, 3, 0);
				case FN_VEC4: return this.packVec(ctx, 4, 0);
				case FN_IVEC2: return this.packVec(ctx, 2, 1);
				case FN_IVEC3: return this.packVec(ctx, 3, 1);
				case FN_IVEC4: return this.packVec(ctx, 4, 1);
				case FN_BVEC2: return this.packVec(ctx, 2, 2);
				case FN_BVEC3: return this.packVec(ctx, 3, 2);
				case FN_BVEC4: return this.packVec(ctx, 4, 2);
				case FN_MAT2: return this.packMat(ctx, 2);
				case FN_MAT3: return this.packMat(ctx, 3);
				case FN_MAT4: return this.packMat(ctx, 4);
				case FN_TRANSPOSE:
					return this.transpose(this.v(ctx, 0));
				case FN_DETERMINANT:
					return this.vec1(determinant(this.v(ctx, 0)));
				case FN_INVERSE:
					return this.inverse(this.v(ctx, 0));
				case FN_IN: {
					float val = this.a(ctx, 0);
					for (int i = 1, n = this.args.size(); i < n; i++) {
						if (this.a(ctx, i) == val) {
							return ONE_1;
						}
					}
					return ZERO_1;
				}
				case FN_BETWEEN: {
					float val = this.a(ctx, 0);
					return val >= this.a(ctx, 1) && val <= this.a(ctx, 2) ? ONE_1 : ZERO_1;
				}
				case FN_EQUALS:
					return Math.abs(this.a(ctx, 0) - this.a(ctx, 1)) <= this.a(ctx, 2) ? ONE_1 : ZERO_1;
				case FN_CLAMP: {
					float[] x = this.v(ctx, 0);
					float[] lo = this.v(ctx, 1);
					float[] hi = this.v(ctx, 2);
					int n = Math.max(x.length, Math.max(lo.length, hi.length));
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						r[i] = Math.max(at(lo, i), Math.min(at(hi, i), at(x, i)));
					}
					return r;
				}
				case FN_MIX: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					float[] t = this.v(ctx, 2);
					int n = Math.max(a.length, Math.max(b.length, t.length));
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						float av = at(a, i);
						r[i] = av + (at(b, i) - av) * at(t, i);
					}
					return r;
				}
				case FN_SMOOTHSTEP: {
					float[] e0 = this.v(ctx, 0);
					float[] e1 = this.v(ctx, 1);
					float[] x = this.v(ctx, 2);
					int n = Math.max(x.length, Math.max(e0.length, e1.length));
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						float lo = at(e0, i);
						float hi = at(e1, i);
						float xv = at(x, i);
						if (hi == lo) {
							r[i] = xv < lo ? 0.0F : 1.0F;
						} else {
							float t = Math.max(0.0F, Math.min(1.0F, (xv - lo) / (hi - lo)));
							r[i] = t * t * (3.0F - 2.0F * t);
						}
					}
					return r;
				}
				case FN_STEP: {
					float[] edge = this.v(ctx, 0);
					float[] x = this.v(ctx, 1);
					int n = Math.max(edge.length, x.length);
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						r[i] = at(x, i) < at(edge, i) ? 0.0F : 1.0F;
					}
					return r;
				}
				case FN_MIN:
				case FN_MAX: {
					if (this.args.isEmpty()) {
						return ZERO_1;
					}
					boolean isMin = this.fn == FN_MIN;
					float[][] vals = this.argVals;
					int n = 1;
					for (int i = 0; i < vals.length; i++) {
						vals[i] = this.args.get(i).eval(ctx);
						if (vals[i].length > n) {
							n = vals[i].length;
						}
					}
					float[] r = this.buf(n);
					for (int c = 0; c < n; c++) {
						float acc = at(vals[0], c);
						for (int i = 1; i < vals.length; i++) {
							acc = isMin ? Math.min(acc, at(vals[i], c)) : Math.max(acc, at(vals[i], c));
						}
						r[c] = acc;
					}
					return r;
				}
				case FN_FRACT: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) {
						double v = x[i];
						r[i] = (float) (v - Math.floor(v));
					}
					return r;
				}
				case FN_ABS: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = Math.abs(x[i]); }
					return r;
				}
				case FN_SIN: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.sin(x[i]); }
					return r;
				}
				case FN_COS: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.cos(x[i]); }
					return r;
				}
				case FN_TAN: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.tan(x[i]); }
					return r;
				}
				case FN_ASIN: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.asin(x[i]); }
					return r;
				}
				case FN_ACOS: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.acos(x[i]); }
					return r;
				}
				case FN_SINH: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.sinh(x[i]); }
					return r;
				}
				case FN_COSH: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.cosh(x[i]); }
					return r;
				}
				case FN_TANH: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.tanh(x[i]); }
					return r;
				}
				case FN_ATAN:
					if (this.args.size() > 1) {
						float[] a = this.v(ctx, 0);
						float[] b = this.v(ctx, 1);
						int n = Math.max(a.length, b.length);
						float[] r = this.buf(n);
						for (int i = 0; i < n; i++) { r[i] = (float) Math.atan2(at(a, i), at(b, i)); }
						return r;
					} else {
						float[] x = this.v(ctx, 0);
						float[] r = this.buf(x.length);
						for (int i = 0; i < x.length; i++) { r[i] = (float) Math.atan(x[i]); }
						return r;
					}
				case FN_ATAN2: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) { r[i] = (float) Math.atan2(at(a, i), at(b, i)); }
					return r;
				}
				case FN_RADIANS: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.toRadians(x[i]); }
					return r;
				}
				case FN_DEGREES: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.toDegrees(x[i]); }
					return r;
				}
				case FN_POW: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) { r[i] = (float) Math.pow(at(a, i), at(b, i)); }
					return r;
				}
				case FN_SQRT: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.sqrt(x[i]); }
					return r;
				}
				case FN_INVERSESQRT: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) {
						double v = x[i];
						r[i] = v > 0.0 ? (float) (1.0 / Math.sqrt(v)) : 0.0F;
					}
					return r;
				}
				case FN_EXP: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.exp(x[i]); }
					return r;
				}
				case FN_EXP2: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.pow(2.0, x[i]); }
					return r;
				}
				case FN_EXP10: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.pow(10.0, x[i]); }
					return r;
				}
				case FN_LOG: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.log(x[i]); }
					return r;
				}
				case FN_LOG2: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) (Math.log(x[i]) * INV_LN_2); }
					return r;
				}
				case FN_LOG10: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.log10(x[i]); }
					return r;
				}
				case FN_FLOOR: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.floor(x[i]); }
					return r;
				}
				case FN_CEIL: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.ceil(x[i]); }
					return r;
				}
				case FN_ROUND: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = (float) Math.round((double) x[i]); }
					return r;
				}
				case FN_TRUNC: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) {
						double v = x[i];
						r[i] = (float) (v >= 0.0 ? Math.floor(v) : Math.ceil(v));
					}
					return r;
				}
				case FN_SIGN: {
					float[] x = this.v(ctx, 0);
					float[] r = this.buf(x.length);
					for (int i = 0; i < x.length; i++) { r[i] = Math.signum(x[i]); }
					return r;
				}
				case FN_MOD: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						double xv = at(a, i);
						double yv = at(b, i);
						r[i] = yv == 0.0 ? 0.0F : (float) (xv - yv * Math.floor(xv / yv));
					}
					return r;
				}
				case FN_HYPOT: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) { r[i] = (float) Math.hypot(at(a, i), at(b, i)); }
					return r;
				}
				case FN_LENGTH: {
					float[] x = this.v(ctx, 0);
					double sum = 0.0;
					for (int i = 0; i < x.length; i++) {
						double f = x[i];
						sum += f * f;
					}
					return this.vec1((float) Math.sqrt(sum));
				}
				case FN_DISTANCE: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					double sum = 0.0;
					for (int i = 0; i < n; i++) {
						double d = at(a, i) - at(b, i);
						sum += d * d;
					}
					return this.vec1((float) Math.sqrt(sum));
				}
				case FN_DOT: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					int n = Math.max(a.length, b.length);
					double sum = 0.0;
					for (int i = 0; i < n; i++) {
						sum += (double) at(a, i) * at(b, i);
					}
					return this.vec1((float) sum);
				}
				case FN_CROSS: {
					float[] a = this.v(ctx, 0);
					float[] b = this.v(ctx, 1);
					float ax = at(a, 0), ay = a.length > 1 ? a[1] : 0.0F, az = a.length > 2 ? a[2] : 0.0F;
					float bx = at(b, 0), by = b.length > 1 ? b[1] : 0.0F, bz = b.length > 2 ? b[2] : 0.0F;
					float[] r = this.buf(3);
					r[0] = ay * bz - az * by;
					r[1] = az * bx - ax * bz;
					r[2] = ax * by - ay * bx;
					return r;
				}
				case FN_NORMALIZE: {
					float[] x = this.v(ctx, 0);
					double sum = 0.0;
					for (int i = 0; i < x.length; i++) {
						double f = x[i];
						sum += f * f;
					}
					float[] r = this.buf(x.length);
					if (sum > 0.0) {
						float inv = (float) (1.0 / Math.sqrt(sum));
						for (int i = 0; i < x.length; i++) {
							r[i] = x[i] * inv;
						}
					} else {
						Arrays.fill(r, 0.0F);
					}
					return r;
				}
				case FN_REFLECT: {
					float[] inc = this.v(ctx, 0);
					float[] norm = this.v(ctx, 1);
					int n = Math.max(inc.length, norm.length);
					double d = 0.0;
					for (int i = 0; i < n; i++) {
						d += (double) at(norm, i) * at(inc, i);
					}
					float[] r = this.buf(n);
					for (int i = 0; i < n; i++) {
						r[i] = (float) (at(inc, i) - 2.0 * d * at(norm, i));
					}
					return r;
				}
				case FN_RANDOM: return this.vec1((float) Math.random());
				case FN_DEFINED: return this.a(ctx, 0) != 0.0F ? ONE_1 : ZERO_1;
				default: return ZERO_1;
			}
		}

		private static float at(final float[] a, final int i) {
			return a[i < a.length ? i : a.length - 1];
		}

		private float[] packVec(final Context ctx, final int n, final int mode) {
			float[] r = this.buf(n);
			int k = 0;
			for (int ai = 0, an = this.args.size(); ai < an; ai++) {
				float[] v = this.args.get(ai).eval(ctx);
				for (int vi = 0; vi < v.length && k < n; vi++) {
					float f = v[vi];
					r[k++] = mode == 1 ? (float) (int) f : mode == 2 ? (f != 0.0F ? 1.0F : 0.0F) : f;
				}
			}
			if (k == 1) {
				float f0 = r[0];
				for (int i = 1; i < n; i++) {
					r[i] = f0;
				}
			} else {
				for (int i = k; i < n; i++) {
					r[i] = 0.0F;
				}
			}
			return r;
		}

		private float[] packMat(final Context ctx, final int dim) {
			float[] r = this.buf(dim * dim);
			Arrays.fill(r, 0.0F);
			if (this.args.size() == 1) {
				float[] v = this.args.get(0).eval(ctx);
				if (v.length == 1) {
					for (int i = 0; i < dim; i++) {
						r[i * dim + i] = v[0];
					}
					return r;
				}
				int srcDim = v.length == 16 ? 4 : v.length == 9 ? 3 : v.length == 4 ? 2 : 0;
				if (srcDim > 0) {
					for (int i = 0; i < dim; i++) {
						r[i * dim + i] = 1.0F;
					}
					int m = Math.min(srcDim, dim);
					for (int col = 0; col < m; col++) {
						for (int row = 0; row < m; row++) {
							r[col * dim + row] = v[col * srcDim + row];
						}
					}
					return r;
				}
			}
			int k = 0;
			for (int ai = 0, an = this.args.size(); ai < an; ai++) {
				float[] v = this.args.get(ai).eval(ctx);
				for (int vi = 0; vi < v.length && k < r.length; vi++) {
					r[k++] = v[vi];
				}
			}
			return r;
		}

		private float[] transpose(final float[] m) {
			int d = m.length == 16 ? 4 : m.length == 9 ? 3 : m.length == 4 ? 2 : 0;
			float[] r = this.buf(m.length);
			if (d == 0) {
				System.arraycopy(m, 0, r, 0, m.length);
				return r;
			}
			for (int col = 0; col < d; col++) {
				for (int row = 0; row < d; row++) {
					r[col * d + row] = m[row * d + col];
				}
			}
			return r;
		}

		private static float determinant(final float[] m) {
			if (m.length == 4) {
				return m[0] * m[3] - m[2] * m[1];
			}
			if (m.length == 9) {
				double a = m[0], d = m[1], g = m[2];
				double b = m[3], e = m[4], h = m[5];
				double c = m[6], f = m[7], i = m[8];
				return (float) (a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g));
			}
			if (m.length == 16) {
				double s0 = (double) m[0] * m[5] - (double) m[4] * m[1];
				double s1 = (double) m[0] * m[6] - (double) m[4] * m[2];
				double s2 = (double) m[0] * m[7] - (double) m[4] * m[3];
				double s3 = (double) m[1] * m[6] - (double) m[5] * m[2];
				double s4 = (double) m[1] * m[7] - (double) m[5] * m[3];
				double s5 = (double) m[2] * m[7] - (double) m[6] * m[3];
				double c5 = (double) m[10] * m[15] - (double) m[14] * m[11];
				double c4 = (double) m[9] * m[15] - (double) m[13] * m[11];
				double c3 = (double) m[9] * m[14] - (double) m[13] * m[10];
				double c2 = (double) m[8] * m[15] - (double) m[12] * m[11];
				double c1 = (double) m[8] * m[14] - (double) m[12] * m[10];
				double c0 = (double) m[8] * m[13] - (double) m[12] * m[9];
				return (float) (s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0);
			}
			return m.length > 0 ? m[0] : 0.0F;
		}

		private float[] inverse(final float[] m) {
			if (m.length == 4) {
				float[] r = this.buf(4);
				double det = (double) m[0] * m[3] - (double) m[2] * m[1];
				if (Math.abs(det) < 1e-12) {
					r[0] = 1; r[1] = 0; r[2] = 0; r[3] = 1;
					return r;
				}
				double inv = 1.0 / det;
				r[0] = (float) (m[3] * inv);
				r[1] = (float) (-m[1] * inv);
				r[2] = (float) (-m[2] * inv);
				r[3] = (float) (m[0] * inv);
				return r;
			}
			if (m.length == 9) {
				float[] r = this.buf(9);
				double a = m[0], b = m[3], c = m[6];
				double d = m[1], e = m[4], f = m[7];
				double g = m[2], h = m[5], i = m[8];
				double c00 = e * i - f * h, c01 = -(d * i - f * g), c02 = d * h - e * g;
				double c10 = -(b * i - c * h), c11 = a * i - c * g, c12 = -(a * h - b * g);
				double c20 = b * f - c * e, c21 = -(a * f - c * d), c22 = a * e - b * d;
				double det = a * c00 + b * c01 + c * c02;
				if (Math.abs(det) < 1e-12) {
					r[0] = 1; r[1] = 0; r[2] = 0;
					r[3] = 0; r[4] = 1; r[5] = 0;
					r[6] = 0; r[7] = 0; r[8] = 1;
					return r;
				}
				double inv = 1.0 / det;
				r[0] = (float) (c00 * inv); r[1] = (float) (c01 * inv); r[2] = (float) (c02 * inv);
				r[3] = (float) (c10 * inv); r[4] = (float) (c11 * inv); r[5] = (float) (c12 * inv);
				r[6] = (float) (c20 * inv); r[7] = (float) (c21 * inv); r[8] = (float) (c22 * inv);
				return r;
			}
			if (m.length == 16) {
				float[] r = this.buf(16);
				double s0 = (double) m[0] * m[5] - (double) m[4] * m[1];
				double s1 = (double) m[0] * m[6] - (double) m[4] * m[2];
				double s2 = (double) m[0] * m[7] - (double) m[4] * m[3];
				double s3 = (double) m[1] * m[6] - (double) m[5] * m[2];
				double s4 = (double) m[1] * m[7] - (double) m[5] * m[3];
				double s5 = (double) m[2] * m[7] - (double) m[6] * m[3];
				double c5 = (double) m[10] * m[15] - (double) m[14] * m[11];
				double c4 = (double) m[9] * m[15] - (double) m[13] * m[11];
				double c3 = (double) m[9] * m[14] - (double) m[13] * m[10];
				double c2 = (double) m[8] * m[15] - (double) m[12] * m[11];
				double c1 = (double) m[8] * m[14] - (double) m[12] * m[10];
				double c0 = (double) m[8] * m[13] - (double) m[12] * m[9];
				double det = s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
				if (Math.abs(det) < 1e-12) {
					Arrays.fill(r, 0.0F);
					r[0] = 1; r[5] = 1; r[10] = 1; r[15] = 1;
					return r;
				}
				double inv = 1.0 / det;
				r[0] = (float) ((m[5] * c5 - m[6] * c4 + m[7] * c3) * inv);
				r[1] = (float) ((-m[1] * c5 + m[2] * c4 - m[3] * c3) * inv);
				r[2] = (float) ((m[13] * s5 - m[14] * s4 + m[15] * s3) * inv);
				r[3] = (float) ((-m[9] * s5 + m[10] * s4 - m[11] * s3) * inv);
				r[4] = (float) ((-m[4] * c5 + m[6] * c2 - m[7] * c1) * inv);
				r[5] = (float) ((m[0] * c5 - m[2] * c2 + m[3] * c1) * inv);
				r[6] = (float) ((-m[12] * s5 + m[14] * s2 - m[15] * s1) * inv);
				r[7] = (float) ((m[8] * s5 - m[10] * s2 + m[11] * s1) * inv);
				r[8] = (float) ((m[4] * c4 - m[5] * c2 + m[7] * c0) * inv);
				r[9] = (float) ((-m[0] * c4 + m[1] * c2 - m[3] * c0) * inv);
				r[10] = (float) ((m[12] * s4 - m[13] * s2 + m[15] * s0) * inv);
				r[11] = (float) ((-m[8] * s4 + m[9] * s2 - m[11] * s0) * inv);
				r[12] = (float) ((-m[4] * c3 + m[5] * c1 - m[6] * c0) * inv);
				r[13] = (float) ((m[0] * c3 - m[1] * c1 + m[2] * c0) * inv);
				r[14] = (float) ((-m[12] * s3 + m[13] * s1 - m[14] * s0) * inv);
				r[15] = (float) ((m[8] * s3 - m[9] * s1 + m[10] * s0) * inv);
				return r;
			}
			float[] r = this.buf(m.length);
			System.arraycopy(m, 0, r, 0, m.length);
			return r;
		}
	}
}
