// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.handler.codec;

import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelOutboundHandlerAdapter;
import io.netty.channel.ChannelPromise;
import java.util.ArrayList;
import java.util.List;

public abstract class MessageToMessageEncoder<I> extends ChannelOutboundHandlerAdapter {
	private ArrayList<Object> reusableOut;

	protected abstract void encode(ChannelHandlerContext ctx, I msg, List<Object> out) throws Exception;

	public boolean acceptOutboundMessage(final Object msg) throws Exception {
		return true;
	}

	@Override
	@SuppressWarnings("unchecked")
	public void write(final ChannelHandlerContext ctx, final Object msg, final ChannelPromise promise) throws Exception {
		if (!this.acceptOutboundMessage(msg)) {
			ctx.write(msg, promise);
			return;
		}
		ArrayList<Object> out = this.reusableOut;
		if (out != null) {
			this.reusableOut = null;
		} else {
			out = new ArrayList<>(4);
		}
		try {
			try {
				this.encode(ctx, (I)msg, out);
			} catch (ClassCastException var6) {
				if (!out.isEmpty()) {
					throw var6;
				}
				ctx.write(msg, promise);
				return;
			}
			int size = out.size();
			if (size == 0) {
				promise.trySuccess();
				return;
			}
			int last = size - 1;
			for (int i = 0; i < last; i++) {
				ctx.write(out.get(i), ctx.newPromise());
			}
			ctx.write(out.get(last), promise);
		} finally {
			out.clear();
			if (this.reusableOut == null) {
				this.reusableOut = out;
			}
		}
	}
}
