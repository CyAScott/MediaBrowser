namespace MediaBrowser.Media;

[JsonConverter(typeof(JsonStringEnumConverter<ReencodeState>))]
public enum ReencodeState
{
    Running,
    Succeeded,
    Failed
}

[ExcludeFromCodeCoverage(Justification = "POCO")]
public record ReencodeStatus
{
    /// <summary>The media that is (or was) re-encoded. It is deleted once the re-encode succeeds.</summary>
    [JsonPropertyName("mediaId")]
    public required Guid MediaId { get; init; }

    [JsonPropertyName("state")]
    public required ReencodeState State { get; init; }

    /// <summary>From 0 to 1, when ffmpeg reports it.</summary>
    [JsonPropertyName("progress")]
    public double? Progress { get; init; }

    /// <summary>The media that replaced <see cref="MediaId"/>, once the re-encode succeeded.</summary>
    [JsonPropertyName("newMediaId")]
    public Guid? NewMediaId { get; init; }

    [JsonPropertyName("error")]
    public string? Error { get; init; }

    [JsonPropertyName("startedOn")]
    public required DateTime StartedOn { get; init; }

    [JsonPropertyName("completedOn")]
    public DateTime? CompletedOn { get; init; }

    /// <summary>
    /// While running: when the re-encode is stopped if it has not finished.
    /// Once finished: when this status is forgotten.
    /// </summary>
    [JsonPropertyName("expiresOn")]
    public required DateTime ExpiresOn { get; init; }
}
