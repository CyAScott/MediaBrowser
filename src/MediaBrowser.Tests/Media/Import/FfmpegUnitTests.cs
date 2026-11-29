using Microsoft.Extensions.Logging.Abstractions;

namespace MediaBrowser.Media.Import;

public class FfmpegUnitTests
{
    static byte[] Atom(string type, int payloadSize = 0)
    {
        var bytes = new byte[8 + payloadSize];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes, (uint)bytes.Length);
        Encoding.ASCII.GetBytes(type).CopyTo(bytes, 4);
        return bytes;
    }

    static byte[] LargeAtom(string type, int payloadSize)
    {
        var bytes = new byte[16 + payloadSize];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(bytes, 1);
        Encoding.ASCII.GetBytes(type).CopyTo(bytes, 4);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt64BigEndian(bytes.AsSpan(8), (ulong)bytes.Length);
        return bytes;
    }

    async static Task<bool?> Scan(params byte[][] atoms)
    {
        using var stream = new MemoryStream(atoms.SelectMany(it => it).ToArray());
        return await Ffmpeg.IsMoovAtEnd(stream);
    }

    [Test(Description = "moov after mdat is reported as at the end")]
    public async Task MoovAfterMdat() =>
        (await Scan(Atom("ftyp", 16), Atom("free"), Atom("mdat", 100), Atom("moov", 20)))
            .ShouldBe(true, "moov follows mdat so the index is at the end of the file");

    [Test(Description = "moov before mdat is reported as fast start")]
    public async Task MoovBeforeMdat() =>
        (await Scan(Atom("ftyp", 16), Atom("moov", 20), Atom("mdat", 100)))
            .ShouldBe(false, "moov precedes mdat so the file is fast start");

    [Test(Description = "64-bit largesize atoms are skipped correctly")]
    public async Task LargeSizeMdat() =>
        (await Scan(Atom("ftyp", 16), LargeAtom("mdat", 100), Atom("moov", 20)))
            .ShouldBe(true, "the largesize mdat should be skipped to find moov after it");

    [Test(Description = "A size 0 mdat extends to end of file so moov is never found")]
    public async Task SizeZeroMdat()
    {
        var mdat = Atom("mdat", 100);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(mdat, 0);
        (await Scan(Atom("ftyp", 16), mdat)).ShouldBeNull("no moov atom exists so the result is unknown");
    }

    [Test(Description = "Files without a moov atom or with corrupt headers are unknown")]
    public async Task Unknown()
    {
        (await Scan(Atom("ftyp", 16), Atom("mdat", 100))).ShouldBeNull("no moov atom exists");
        (await Scan(Atom("ftyp", 16), [0, 0, 0, 4, (byte)'b', (byte)'a', (byte)'d', (byte)'!'], Atom("moov"))).ShouldBeNull("a corrupt atom size stops the scan");
        (await Scan()).ShouldBeNull("an empty file has no atoms");
    }

    static string TestDirectory()
    {
        var directory = Path.Combine(Path.GetTempPath(), "MediaBrowserTests", nameof(FfmpegUnitTests));
        Directory.CreateDirectory(directory);
        return directory;
    }

    static async Task Remux(string input, string output, params string[] args)
    {
        using var ffmpeg = Process.Start("ffmpeg", ["-y", "-v", "quiet", "-i", input, .. args, "-c", "copy", output])!;
        await ffmpeg.WaitForExitAsync();
        ffmpeg.ExitCode.ShouldBe(0, $"ffmpeg should remux {input} to {output}");
    }

    static Ffmpeg CreateSut()
    {
        var config = new ConfigurationManager();
        config.AddInMemoryCollection(new Dictionary<string, string?>
        {
            {"media:importExtensions:mp4:order", "1"},
            {"media:importExtensions:mp4:mime", "video/mp4"},
            {"media:importExtensions:mp4:ext", "mp4"}
        });
        return new Ffmpeg(NullLogger<Ffmpeg>.Instance, new(config));
    }

    [Test(Description = "GetMediaInfo fails if the moov atom is at the end of the file and accepts fast start files")]
    public async Task GetMediaInfoFailsIfMoovPositionIsInvalid()
    {
        var directory = TestDirectory();
        var original = Path.Combine(directory, "video.mp4");
        var moovAtEnd = Path.Combine(directory, "video-moov-at-end.mp4");
        var fastStart = Path.Combine(directory, "video-faststart.mp4");
        await Files.Mp4(original);
        await Remux(original, moovAtEnd);
        await Remux(original, fastStart, "-movflags", "+faststart");

        (await Ffmpeg.IsMoovAtEnd(moovAtEnd)).ShouldBe(true, "ffmpeg writes moov after mdat by default");
        (await Ffmpeg.IsMoovAtEnd(fastStart)).ShouldBe(false, "+faststart moves moov before mdat");

        var sut = CreateSut();

        var moovAtEndInfo = await sut.GetMediaInfo(moovAtEnd);
        moovAtEndInfo.ShouldBeNull("iOS cannot stream a file with moov after mdat");

        var fastStartInfo = await sut.GetMediaInfo(fastStart);
        fastStartInfo.ShouldNotBeNull("a fast start file is playable on iOS");
    }

    [Test(Description = "GetMediaInfo accepts a video with 2 streams and rejects a video with more than 2 streams")]
    public async Task GetMediaInfoFailsIfVideoHasMoreThanTwoStreams()
    {
        var directory = TestDirectory();
        var original = Path.Combine(directory, "video-streams.mp4");
        var extraStreams = Path.Combine(directory, "video-extra-streams.mp4");
        await Files.Mp4(original);
        await Remux(original, extraStreams, "-map", "0:v", "-map", "0:a", "-map", "0:a");

        var sut = CreateSut();

        var originalInfo = await sut.GetMediaInfo(original);
        originalInfo.ShouldNotBeNull("a video with only h264 video and aac audio streams is supported");
        originalInfo.Value.response.Streams!.Count.ShouldBe(2, "the test video has one video and one audio stream");
        originalInfo.Value.mime.ShouldBe("video/mp4", "the mime type should come from the mp4 import extension");

        var extraStreamsInfo = await sut.GetMediaInfo(extraStreams);
        extraStreamsInfo.ShouldBeNull("a video with a second audio stream has 3 streams, which iOS cannot play");
    }
}
