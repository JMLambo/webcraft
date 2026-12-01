// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.handler.codec;

import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import java.util.ArrayList;
import java.util.List;

public abstract class MessageToMessageDecoder<I> extends ChannelInboundHandlerAdapter {
	private ArrayList<Object> reusableOut;

	protected abstract void decode(ChannelHandlerContext ctx, I msg, List<Object> out) throws Exception;

	public boolean acceptInboundMessage(final Object msg) throws Exception {
		return true;
	}

	@Override
	@SuppressWarnings("unchecked")
	public void channelRead(final ChannelHandlerContext ctx, final Object msg) throws Exception {
		if (!this.acceptInboundMessage(msg)) {
			ctx.fireChannelRead(msg);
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
				this.decode(ctx, (I)msg, out);
			} catch (ClassCastException var5) {
				if (!out.isEmpty()) {
					throw var5;
				}
				ctx.fireChannelRead(msg);
				return;
			}
			for (int i = 0, n = out.size(); i < n; i++) {
				ctx.fireChannelRead(out.get(i));
			}
		} finally {
			out.clear();
			if (this.reusableOut == null) {
				this.reusableOut = out;
			}
		}
	}
}
